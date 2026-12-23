/**
 * URL values as config, vendors and modules write them: what one parses to,
 * which part of it a caller needs, and the shapes an adapter relies on — an
 * http(s) URL it can call, and a base URL without a trailing slash.
 *
 * Parsing here never throws. A caller that needs a bad URL to *fail* asks
 * `fetch/url-guard.ts`, which is the guard, not a reader.
 */

/**
 * Parses a URL without throwing.
 *
 * @param value - A URL as written, not yet validated.
 * @returns The parsed URL, or `undefined` when `URL` rejects it.
 */
export function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/**
 * The host of a URL — `host:port` as `URL` reports it — or `undefined` when the
 * URL does not parse or has no host. For display: two results with the same
 * title are told apart by where they point.
 *
 * @param value - A URL as written, not yet validated.
 * @returns Its host, when `URL` can parse it and it has one.
 */
export function hostOf(value: string): string | undefined {
  const host = parseUrl(value)?.host;
  // `file:` and other hostless schemes parse to an empty host; there is no host
  // to show, which is not the same fact as an empty one.
  return host === "" ? undefined : host;
}

/**
 * The origin of a URL, or `undefined` when it is not one yet.
 *
 * @param value - A URL as written, not yet validated.
 * @returns Its origin, when `URL` can parse it.
 */
export function originOf(value: string): string | undefined {
  return parseUrl(value)?.origin;
}

/**
 * A hostname in the shape comparisons use: `URL` keeps the brackets around an
 * IPv6 literal, and case is not part of a name.
 *
 * A trailing dot is left for the caller. Dropping it is a decision each caller
 * makes for its own question — `isBlockedHost` treats `example.com.` as the same
 * name, while the address path keeps the name as written so the socket cannot
 * be sent to a different one.
 *
 * @param hostname - The hostname as `URL` reports it.
 * @returns The unbracketed, lowercased hostname.
 */
export function normalizeHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/**
 * Removes the trailing slashes a configured base URL may end with, so a path
 * can be appended without doubling them.
 *
 * @param url - The configured base URL.
 * @returns The same URL without its trailing slashes.
 */
function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * The base URL an adapter builds its paths from: demoted to the one shape a
 * path may be appended to. Config values are trimmed by the resolver already;
 * trimming here too means a directly constructed adapter — a test or internal
 * caller — cannot produce a `//` path or carry stray whitespace into a request.
 *
 * @param baseUrl - The base URL as configured or handed in, if any.
 * @returns The trimmed URL without trailing slashes; `""` when there is none.
 */
export function normalizedBaseUrl(baseUrl: string | undefined): string {
  return stripTrailingSlashes(baseUrl?.trim() ?? "");
}

/**
 * Whether a value is an http(s) URL: the only schemes an adapter built on
 * `fetch` can talk to.
 *
 * @param url - The value to check.
 * @returns True when it parses and uses http or https.
 */
export function isHttpUrl(url: string): boolean {
  const protocol = parseUrl(url)?.protocol;
  return protocol !== undefined && isHttpScheme(protocol);
}

/**
 * Whether a parsed URL's protocol is one this package speaks. For
 * callers that already hold the `URL` and must not parse a second time.
 *
 * @param protocol - `URL.protocol`, such as `"https:"`.
 * @returns True for `http:` and `https:`.
 */
export function isHttpScheme(protocol: string): boolean {
  return protocol === "http:" || protocol === "https:";
}

/**
 * Resolves an href-like value against a base URL without throwing, accepting
 * only http(s) destinations. Protocol-relative, root-relative and path-relative
 * values are resolved by the URL standard; `javascript:` and other schemes are
 * rejected as `undefined`.
 *
 * @param value - The URL or href to resolve.
 * @param base - The base URL to resolve relative values against.
 * @returns The resolved http(s) URL, or `undefined` when unusable.
 */
export function resolveHttpUrl(value: string, base: string): URL | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed, base);
  } catch {
    return undefined;
  }
  return isHttpScheme(url.protocol) ? url : undefined;
}

/**
 * Whether a hostname is a domain itself or one of its subdomains. Matching is
 * label-aware, so `evilduckduckgo.com` is not inside `duckduckgo.com`.
 *
 * @param hostname - The hostname as `URL` reports it.
 * @param domain - The domain to check against.
 * @returns True for the domain itself or a subdomain.
 */
export function isHostWithinDomain(hostname: string, domain: string): boolean {
  const host = stripTrailingDot(normalizeHostname(hostname));
  const base = stripTrailingDot(normalizeHostname(domain));
  if (!base) return false;
  return host === base || host.endsWith(`.${base}`);
}

function stripTrailingDot(hostname: string): string {
  return hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
}

/**
 * Whether a URL points at the machine it runs on: the loopback names an
 * adapter uses to decide it is talking to a local server (Ollama), not to a
 * vendor.
 *
 * @param value - A URL as written, not yet validated.
 * @returns True for a loopback host; an unparseable URL counts as one, so the
 *   local defaults stay the default.
 */
export function isLocalBaseUrl(value: string): boolean {
  const hostname = parseUrl(value)?.hostname;
  if (hostname === undefined) return true;
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "0.0.0.0" ||
    hostname === "[::1]"
  );
}
