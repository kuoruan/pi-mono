/**
 * Proxy routing: which outbound requests go through a proxy. Pure rules only —
 * the dispatchers that carry a request live in `proxy-agents.ts`.
 *
 * The setting comes from the config (`proxy`), one per path — `api` for a
 * provider's own endpoint, `fetch` for the page pipeline. What it resolves to is
 * decided per request *and per redirect hop*: `NO_PROXY` can send one request
 * direct and the next one through the proxy.
 *
 * Only the environment variables are read — `HTTPS_PROXY`, `HTTP_PROXY` and
 * `NO_PROXY`, in either case. Operating-system proxy settings, PAC files and
 * `ALL_PROXY` are out of scope, and the docs say so.
 */

/** One path's proxy setting. `invalid` is a config the user has to fix. */
export type ProxySetting =
  | { kind: "direct" }
  | { kind: "env" }
  | { kind: "proxy"; url: string }
  | { kind: "invalid"; reason: string };

/** Where one request goes. */
export type ProxyRoute = { kind: "direct" } | { kind: "proxy"; url: string };

const MODE_DIRECT = "direct";
const MODE_ENV = "env";
const HTTP_PROXY_ENV = "HTTP_PROXY";
const HTTPS_PROXY_ENV = "HTTPS_PROXY";
const NO_PROXY_ENV = "NO_PROXY";

/**
 * Reads a proxy variable in either case, as every tool that honours these does.
 *
 * @param name - The upper-case variable name.
 * @returns The trimmed value, or `undefined` when unset or blank.
 */
function envValue(name: string): string | undefined {
  const raw = process.env[name] ?? process.env[name.toLowerCase()];
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Parses one config value into a setting.
 *
 * @param value - `"direct"`, `"env"`, a proxy URL, or nothing at all.
 * @returns The setting; an unusable value becomes `invalid` and fails closed.
 */
export function parseProxySetting(value: unknown): ProxySetting {
  if (value === undefined) return { kind: "direct" };
  if (value === MODE_DIRECT) return { kind: "direct" };
  if (value === MODE_ENV) return { kind: "env" };
  if (typeof value !== "string") {
    return { kind: "invalid", reason: `expected a string or an object, got ${typeof value}` };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    // The value is not echoed: it can carry credentials in its userinfo, and a
    // reason travels into reports and tool output.
    return { kind: "invalid", reason: "not an http(s) URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { kind: "invalid", reason: `unsupported proxy protocol: ${parsed.protocol}` };
  }
  if (!parsed.hostname) return { kind: "invalid", reason: "the proxy URL has no host" };
  return { kind: "proxy", url: value };
}

/**
 * Whether `NO_PROXY` exempts this URL.
 *
 * Entries are comma-separated: `*` for everything, a host, a leading-dot or
 * `*.` domain suffix, each optionally with a port. CIDR notation is not
 * supported, which the docs state.
 *
 * @param url - The request being routed.
 * @returns Whether the request must go direct.
 */
export function noProxyMatch(url: URL): boolean {
  const list = envValue(NO_PROXY_ENV);
  if (!list) return false;
  // The trailing dot is the same name: `example.com.` is what a FQDN looks like.
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");

  for (const raw of list.split(",")) {
    const entry = raw.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;

    // `[::1]:8080` keeps its colons inside the brackets; every other entry has
    // at most one, before the port.
    const bracketed = entry.startsWith("[");
    const close = bracketed ? entry.indexOf("]") : -1;
    let hostPart = entry;
    let portPart: string | undefined;
    if (bracketed && close !== -1) {
      hostPart = entry.slice(0, close + 1);
      const rest = entry.slice(close + 1);
      if (rest.startsWith(":")) portPart = rest.slice(1);
    } else if (entry.split(":").length > 2) {
      // A bare IPv6 entry (`::1`) has colons but no port.
      hostPart = entry;
    } else {
      const colon = entry.lastIndexOf(":");
      if (colon !== -1) {
        hostPart = entry.slice(0, colon);
        portPart = entry.slice(colon + 1);
      }
    }
    if (portPart && portPart !== port) continue;

    const name = hostPart
      .replace(/^\[|\]$/g, "")
      .replace(/^\*/, "")
      .replace(/\.$/, "");
    if (!name) continue;
    if (host === name) return true;
    if (host.endsWith(name.startsWith(".") ? name : `.${name}`)) return true;
  }
  return false;
}

/**
 * The proxy URL the environment names for this scheme.
 *
 * @param url - The request being routed.
 * @returns The proxy URL, or `undefined` when none applies.
 */
function envProxyUrl(url: URL): string | undefined {
  const own = url.protocol === "https:" ? envValue(HTTPS_PROXY_ENV) : undefined;
  return own ?? envValue(HTTP_PROXY_ENV);
}

/**
 * Decides where one request goes.
 *
 * @param setting - The path's setting.
 * @param url - The request being routed.
 * @returns `direct`, or the proxy that carries it.
 * @throws Error when the setting or the environment's proxy URL is unusable —
 *   a misconfigured proxy fails the request rather than silently going direct.
 */
export function routeFor(setting: ProxySetting, url: URL): ProxyRoute {
  if (setting.kind === "invalid") {
    throw new Error(`Proxy is misconfigured: ${setting.reason}`);
  }
  if (setting.kind === "direct") return { kind: "direct" };

  let proxyUrl: string;
  if (setting.kind === "proxy") {
    proxyUrl = setting.url;
  } else {
    const fromEnv = envProxyUrl(url);
    if (!fromEnv) return { kind: "direct" };
    proxyUrl = fromEnv;
  }
  if (noProxyMatch(url)) return { kind: "direct" };

  const checked = parseProxySetting(proxyUrl);
  if (checked.kind !== "proxy") {
    const reason = checked.kind === "invalid" ? checked.reason : "no proxy URL";
    throw new Error(`Proxy is misconfigured: ${reason}`);
  }
  return { kind: "proxy", url: checked.url };
}
