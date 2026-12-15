/**
 * `web_fetch` — the tool registration and its render.
 *
 * The URL is checked statically before the interceptor → provider chain runs;
 * the chain itself, truncation and spilling live in `fetchUrlContent`.
 */

import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { readConfig } from "#src/config/config.ts";
import { getVisibleProviderNames, instantiateProvider } from "#src/config/instantiate.ts";
import { providerChainOf } from "#src/config/slots.ts";
import {
  type FetchCacheOptions,
  type FetchDetails,
  type FetchFallbackOptions,
  fetchUrlContent,
} from "#src/fetch/content.ts";
import { parseAndAssertHttpUrl } from "#src/fetch/url-guard.ts";
import type { WebboxSession } from "#src/session.ts";
import { mapWithConcurrency } from "#src/support/concurrency.ts";

import { DEFAULT_WEB_FETCH_GUIDELINES, DEFAULT_WEB_FETCH_SNIPPET } from "./defaults.ts";
import { providerParameter } from "./provider-param.ts";
import { renderCallLine, renderErrorLine, renderPartialLine, withBackend } from "./render.ts";
import type { TextToolResult } from "./result.ts";

/**
 * Registers `web_fetch`, bound to the fetch provider the session holds. A
 * session with no fetch binding — a disabled or invalid slot — registers no
 * tool, the same rule `web_search` follows.
 *
 * @param pi - The host API to register into.
 * @param session - This load's session: the catalog, the fetcher, the binding.
 */
const MAX_BATCH_URLS = 10;
const BATCH_CONCURRENCY = 4;

export interface FetchItemSuccess extends FetchDetails {
  ok: true;
}

export interface FetchItemFailure {
  url: string;
  ok: false;
  error: string;
}

export type FetchItemDetails = FetchItemSuccess | FetchItemFailure;

export interface BatchFetchDetails {
  batch: true;
  items: FetchItemDetails[];
  successCount: number;
  failureCount: number;
}

export type FetchToolDetails = FetchDetails | BatchFetchDetails;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeFetchUrls(params: { url?: unknown; urls?: unknown }): {
  urls: string[];
  batch: boolean;
} {
  const single = typeof params.url === "string" ? params.url : undefined;
  const rawList = params.urls;
  if (single !== undefined && rawList !== undefined) {
    throw new Error("Provide either url or urls, not both.");
  }
  if (single === undefined && rawList === undefined) {
    throw new Error("Provide url or urls.");
  }
  if (rawList !== undefined) {
    if (!Array.isArray(rawList) || rawList.length === 0) {
      throw new Error("urls must contain at least one URL");
    }
    if (rawList.length > MAX_BATCH_URLS) {
      throw new Error(`urls accepts at most ${MAX_BATCH_URLS} URLs`);
    }
    const unique: string[] = [];
    for (const entry of rawList) {
      if (typeof entry !== "string" || entry.trim() === "") {
        throw new Error("urls must contain non-empty strings");
      }
      const url = entry.trim();
      if (!unique.includes(url)) unique.push(url);
    }
    return { urls: unique, batch: true };
  }
  return { urls: [single as string], batch: false };
}

export function registerWebFetchTool(pi: ExtensionAPI, session: WebboxSession): void {
  if (!session.providers.fetch) return;

  const config = readConfig();
  const guidance = config.guidance?.fetch ?? {};
  const visibleProviders = getVisibleProviderNames(
    session.catalog,
    config,
    session.providers.fetch,
    "fetch",
  );

  pi.registerTool({
    name: "web_fetch",
    label: "Web Fetch",
    description:
      guidance.description ??
      "Fetch one URL or a batch of URLs. Returns readable text by default, Markdown with format 'markdown', or the raw body with format 'raw'. http and https only; long content is truncated.",
    promptSnippet: guidance.promptSnippet ?? DEFAULT_WEB_FETCH_SNIPPET,
    promptGuidelines: guidance.promptGuidelines ?? DEFAULT_WEB_FETCH_GUIDELINES,
    parameters: Type.Object({
      url: Type.Optional(
        Type.String({
          description: "The URL to fetch. Must be http or https. Provide either url or urls.",
        }),
      ),
      urls: Type.Optional(
        Type.Array(Type.String(), {
          description: `Batch of URLs to fetch (at most ${MAX_BATCH_URLS}). Provide either url or urls.`,
          minItems: 1,
          maxItems: MAX_BATCH_URLS,
        }),
      ),
      // A plain string enum for the same reason the `provider` parameter is one:
      // every provider accepts it.
      format: Type.Optional(
        Type.Unsafe<"text" | "markdown" | "raw">({
          type: "string",
          enum: ["text", "markdown", "raw"],
          description:
            "How to return the page: 'text' extracts readable text, 'markdown' converts HTML to Markdown, 'raw' returns the body as received. Default: 'text'.",
        }),
      ),
      fresh: Type.Optional(
        Type.Boolean({
          description:
            "Bypass a cached result and fetch again (only when persistent caching is enabled).",
        }),
      ),
      ...providerParameter(visibleProviders, "web_fetch"),
    }),

    async execute(_toolCallId, params, signal, onUpdate, _ctx) {
      const { format = "text" } = params;
      const { urls, batch } = normalizeFetchUrls(params);
      // The parameter is absent when no other provider can fetch, so the static
      // parameter type cannot promise a string here.
      const override = typeof params.provider === "string" ? params.provider : undefined;
      for (const url of urls) parseAndAssertHttpUrl(url);

      const cache = session.contentCache;
      const callConfig = readConfig();
      const fallbackCandidates =
        override === undefined
          ? providerChainOf(session.providers.fetch)
              .slice(1)
              .map((name) => ({
                name,
                provider: () =>
                  instantiateProvider(session.catalog, callConfig, {
                    tool: "fetch",
                    override: name,
                    pageFetcher: session.pageFetcher,
                  }).provider,
              }))
          : [];
      const fallback: FetchFallbackOptions | undefined =
        fallbackCandidates.length > 0 ? { candidates: fallbackCandidates } : undefined;
      const fetchOne = async (url: string): Promise<{ text: string; details: FetchDetails }> => {
        // The provider is resolved only once that chain needs it, so a missing
        // credential is reported by the provider that would use it rather than
        // pre-empting an interceptor that would have answered the URL.
        const cacheOptions: FetchCacheOptions | undefined = cache
          ? {
              fresh: params.fresh === true,
              lookup: (provider, target, requestFormat) =>
                cache.lookup({ provider, url: target, format: requestFormat }),
              store: async ({
                provider,
                url: target,
                format: requestFormat,
                response,
                bodyText,
              }) => {
                const meta = await cache.put({
                  url: target,
                  format: requestFormat,
                  backend: provider,
                  title: response.title,
                  contentType: response.contentType,
                  contentLength: response.contentLength,
                  originalContentType: response.originalContentType,
                  pageCount: response.pageCount,
                  finalUrl: response.finalUrl,
                  text: bodyText,
                });
                return meta ? { contentId: meta.contentId } : undefined;
              },
              isCacheable: (provider, target) => {
                const parsed = new URL(target);
                if (parsed.username || parsed.password) return false;
                const targetHeaders = callConfig.headers?.[provider]?.target;
                return !targetHeaders || Object.keys(targetHeaders).length === 0;
              },
            }
          : undefined;
        const result = await fetchUrlContent(url, {
          format,
          signal,
          cache: cacheOptions,
          fallback,
          provider: () => {
            const resolved = instantiateProvider(session.catalog, callConfig, {
              tool: "fetch",
              bound: session.providers.fetch?.name,
              override,
              pageFetcher: session.pageFetcher,
            });
            return resolved.provider;
          },
          interceptors: session.interceptors.interceptors,
        });
        const details = result.details;
        let text = result.text;
        if (details.fallbackUsed && details.attempts) {
          const failed = details.attempts
            .filter((attempt) => attempt.outcome === "failure")
            .map((attempt) => `${attempt.provider} (${attempt.category ?? "failed"})`)
            .join(", ");
          const notice = `**Fetch fallback:** ${failed} failed; served by ${details.backend ?? "fallback provider"}.\n\n`;
          text = notice + text;
        }
        return { text, details };
      };

      if (!batch) {
        const url = urls[0] as string;
        onUpdate?.({
          content: [{ type: "text", text: `Fetching ${url}...` }],
          details: { url } as FetchDetails,
        });
        const { text, details } = await fetchOne(url);
        return {
          content: [{ type: "text", text }],
          details,
        } satisfies TextToolResult<FetchDetails>;
      }

      onUpdate?.({
        content: [{ type: "text", text: `Fetching ${urls.length} URLs...` }],
        details: { url: urls.join(", ") } as FetchDetails,
      });
      const outcomes = await mapWithConcurrency(
        urls,
        BATCH_CONCURRENCY,
        async (url): Promise<{ item: FetchItemDetails; text?: string }> => {
          try {
            const { details, text } = await fetchOne(url);
            return { item: { ...details, ok: true }, text };
          } catch (error) {
            if (signal?.aborted) throw error;
            return { item: { url, ok: false, error: errorMessage(error) } };
          }
        },
        signal,
      );
      const items = outcomes.map((outcome) => outcome.item);
      const successCount = items.filter((item) => item.ok).length;
      const failureCount = items.length - successCount;
      const sections = outcomes.map(({ item, text }) =>
        item.ok ? (text ?? "") : `**Fetch failed:** ${item.url}\n\n${item.error}`,
      );
      const details: BatchFetchDetails = {
        batch: true,
        items,
        successCount,
        failureCount,
      };
      return {
        content: [{ type: "text", text: sections.join("\n\n---\n\n") }],
        details,
      } satisfies TextToolResult<BatchFetchDetails>;
    },

    renderCall(args, theme) {
      const urls = Array.isArray(args.urls) ? args.urls : undefined;
      return renderCallLine(
        theme,
        "WebFetch",
        urls ? `${urls.length} URLs` : String(args.url ?? ""),
        [
          args.format && args.format !== "text" ? ` (${args.format})` : "",
          args.provider ? ` via ${args.provider}` : "",
          args.fresh ? " (fresh)" : "",
        ].join(""),
      );
    },

    renderResult(result, { expanded, isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Fetching...");
      if (context.isError) return renderErrorLine(result, theme);
      const details = result.details as FetchToolDetails | undefined;
      if (details && "batch" in details) {
        let text = theme.fg(
          "success",
          `✓ Fetched ${details.successCount}/${details.items.length} URLs`,
        );
        if (details.failureCount > 0)
          text += theme.fg("warning", ` (${details.failureCount} failed)`);
        if (expanded) {
          for (const item of details.items) {
            text += item.ok
              ? `\n  ${theme.fg("dim", `• ${item.url}`)}`
              : `\n  ${theme.fg("error", `• ${item.url}: ${item.error}`)}`;
          }
        }
        return new Text(text, 0, 0);
      }
      // The provider that actually ran: the named per-call provider when the
      // call passed one, otherwise the bound provider; absent when an
      // interceptor answered.
      let text = withBackend(theme, theme.fg("success", "✓ Fetched"), details?.backend);
      if (details?.title) text += theme.fg("muted", `: ${details.title}`);
      if (details?.truncation?.truncated) text += theme.fg("warning", " (truncated)");
      if (expanded) text += renderFetchedContentPreview(details, theme);
      return new Text(text, 0, 0);
    },
  });
}

function renderFetchedContentPreview(details: FetchDetails | undefined, theme: Theme): string {
  const preview = details?.preview;
  if (!preview) return "";

  let text = "";
  for (const line of preview.lines) {
    text += `\n  ${theme.fg("dim", line)}`;
  }
  // Different omissions, and each says what happened: the response was cut
  // short (a file holds the rest), or only the preview is short (the model
  // already has everything, so pointing at a file would lie).
  if (details?.fullOutputPath) {
    text += `\n  ${theme.fg("warning", `Full content: ${details.fullOutputPath}`)}`;
  } else if (preview.omittedLines > 0) {
    text += `\n  ${theme.fg("muted", `... ${preview.omittedLines} more lines (preview only)`)}`;
  }
  return text;
}
