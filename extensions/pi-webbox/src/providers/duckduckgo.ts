import type {
  ProviderCredentials,
  ProviderRuntime,
  SearchContext,
  SearchProvider,
  SearchResponse,
  SearchResult,
} from "#src/catalog/types.ts";
import { USER_AGENT } from "#src/constants.ts";
import { VendorBackedProvider } from "#src/providers/vendor.ts";
import {
  childNodes,
  findAllByClass,
  findFirstByClass,
  getAttribute,
  getText,
  getVisibleText,
  hasClass,
  parseHtml,
  type HtmlDocument,
} from "#src/support/html.ts";
import { apiError } from "#src/support/http.ts";
import { isHostWithinDomain, resolveHttpUrl } from "#src/support/url.ts";

const DUCKDUCKGO_SEARCH_URL = "https://html.duckduckgo.com/html/";
const DUCKDUCKGO_DOMAIN = "duckduckgo.com";

// Strong challenge-page markers. Text patterns are checked separately against
// visible page text with the query removed, so a query or result that merely
// mentions one of these words is not mistaken for a challenge page.
const CHALLENGE_MARKERS = [
  "anomaly-modal",
  "anomalydetectionblock",
  "ddg.deep.is506",
  "cc=botnet",
] as const;
const CHALLENGE_TEXT_PATTERNS = [
  "verify you are human",
  "unusual traffic",
  "access denied",
  "robot check",
  "captcha",
  "unfortunately, bots use duckduckgo too",
] as const;

export const DUCKDUCKGO_PROVIDER_META = {
  name: "duckduckgo",
  label: "DuckDuckGo",
  capabilities: { search: true, fetch: false },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new DuckduckgoProvider({ headers: creds.headers?.api, proxy: runtime?.proxy }),
} as const;

function isDuckduckgoHost(hostname: string): boolean {
  return isHostWithinDomain(hostname, DUCKDUCKGO_DOMAIN);
}

function isAdUrl(url: URL): boolean {
  return isDuckduckgoHost(url.hostname) && url.pathname === "/y.js";
}

/**
 * Resolves a result href to the page it points at, unwrapping DuckDuckGo's
 * redirect links (`//duckduckgo.com/l/?uddg=...`).
 *
 * @param href - The raw result link.
 * @returns The destination URL, or `undefined` when it is not a usable result.
 */
function resultUrl(href: string): URL | undefined {
  const trimmed = href.trim();
  // Result links are absolute, protocol-relative, or DDG's own /l/ redirect;
  // relative fragments and non-http schemes are not destinations.
  if (!/^(?:https?:)?\/\//i.test(trimmed) && !trimmed.startsWith("/l/")) return undefined;
  const parsed = resolveHttpUrl(trimmed, DUCKDUCKGO_SEARCH_URL);
  if (!parsed || isAdUrl(parsed)) return undefined;
  if (isDuckduckgoHost(parsed.hostname) && parsed.pathname.startsWith("/l/")) {
    const target = parsed.searchParams.get("uddg");
    if (!target) return undefined;
    const resolved = resolveHttpUrl(target, DUCKDUCKGO_SEARCH_URL);
    return resolved && !isAdUrl(resolved) ? resolved : undefined;
  }
  return parsed;
}

/**
 * Parses result blocks by class token. Selector names and redirect cleanup
 * follow the MIT-licensed community implementations (`duckduckgo-websearch`
 * `parseResults` and `@pi-unipi/unipi` `parseDDGResults`).
 *
 * @param document - The parsed response document.
 * @returns The rows, in document order.
 */
function parseDuckduckgoRows(document: HtmlDocument): SearchResult[] {
  const rows: SearchResult[] = [];
  for (const block of findAllByClass(document.children, "result", { stopAtMatch: true })) {
    if (hasClass(block, "result--ad")) continue;
    const nodes = childNodes(block);
    const link = findFirstByClass(nodes, "result__a");
    if (!link) continue;
    const title = getText(link);
    const url = resultUrl(getAttribute(link, "href") ?? "");
    if (!title || !url) continue;
    const snippetNode = findFirstByClass(nodes, "result__snippet");
    const snippet = snippetNode ? getText(snippetNode) : "";
    rows.push({ title, url: url.toString(), snippet });
  }
  return rows;
}

function challengeError(matched: string): Error {
  return new Error(
    `DuckDuckGo Search failed: DuckDuckGo returned a challenge page instead of results (matched "${matched}")`,
  );
}

function challengeErrorFor(html: string, query: string, visibleText: string): Error | undefined {
  const lowerHtml = html.toLowerCase();
  const marker = CHALLENGE_MARKERS.find((candidate) => lowerHtml.includes(candidate));
  if (marker) return challengeError(marker);
  if (/\bid=["']challenge-form["']/i.test(html)) return challengeError("challenge-form");
  const normalizedQuery = query.trim().toLowerCase();
  const withoutQuery = normalizedQuery ? visibleText.split(normalizedQuery).join(" ") : visibleText;
  const pattern = CHALLENGE_TEXT_PATTERNS.find((candidate) => withoutQuery.includes(candidate));
  return pattern ? challengeError(pattern) : undefined;
}

function isNoResultsPage(document: HtmlDocument, visibleText: string): boolean {
  if (findFirstByClass(document.children, "no-results")) return true;
  return /\bno results\b/.test(visibleText);
}

/**
 * Parses DuckDuckGo's HTML response into the tool's result shape.
 *
 * @param html - The response body.
 * @param maxResults - The requested result count.
 * @param query - The query the response answers, excluded from challenge text matching.
 * @returns The results the tool reports.
 * @throws Error when the page is a bot/challenge page or an unrecognized response.
 */
function parseDuckduckgoResults(html: string, maxResults: number, query: string): SearchResult[] {
  const document = parseHtml(html);
  const rows = parseDuckduckgoRows(document);
  if (rows.length === 0) {
    const visibleText = getVisibleText(document).toLowerCase();
    const challenge = challengeErrorFor(html, query, visibleText);
    if (challenge) throw challenge;
    if (!isNoResultsPage(document, visibleText)) {
      throw new Error(
        "DuckDuckGo Search failed: unexpected HTML response without results or a no-results page",
      );
    }
  }
  return rows.slice(0, maxResults);
}

export class DuckduckgoProvider extends VendorBackedProvider implements SearchProvider {
  readonly name = DUCKDUCKGO_PROVIDER_META.name;
  readonly label = DUCKDUCKGO_PROVIDER_META.label;

  async search(query: string, context: SearchContext): Promise<SearchResponse> {
    const { maxResults, signal } = context;
    const body = new URLSearchParams({ q: query, b: "" }).toString();
    const res = await this.request(DUCKDUCKGO_SEARCH_URL, {
      method: "POST",
      headers: {
        Accept: "text/html",
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": USER_AGENT,
      },
      body,
      signal,
    });
    if (!res.ok) throw await apiError(this.label, "Search", res);
    const html = await res.text();
    return { results: parseDuckduckgoResults(html, maxResults, query) };
  }
}
