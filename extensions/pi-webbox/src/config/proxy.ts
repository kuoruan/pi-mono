/**
 * The config's `proxy` key, resolved into one setting per path.
 *
 * A string applies to every path; an object decides each path separately and an
 * omitted key means `direct`. Nothing is inherited between the forms: a missing
 * key is the default, never an echo of the other path's choice.
 */

import { parseProxySetting, type ProxySetting } from "#src/support/proxy.ts";

import type { WebToolsConfig } from "./schema.ts";

/** The proxy setting each path runs with. */
export interface ProxySettings {
  /** A provider's own API requests. */
  api: ProxySetting;
  /** The built-in page pipeline: `web_fetch`'s direct fetch and `fetchPage`. */
  fetch: ProxySetting;
}

/**
 * Resolves the config's `proxy` key.
 *
 * @param config - The parsed config.
 * @returns One setting per path, `direct` where the config says nothing.
 */
export function proxySettingsFor(config: WebToolsConfig): ProxySettings {
  const raw: unknown = config.proxy;
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    // An unknown key is a typo, and a typo means the request must fail rather
    // than quietly go direct: `fetxh` cannot be read as "no proxy configured".
    const unknown = Object.keys(raw).filter((key) => key !== "api" && key !== "fetch");
    if (unknown.length > 0) {
      const invalid: ProxySetting = {
        kind: "invalid",
        reason: `unknown key: ${unknown.join(", ")}`,
      };
      return { api: invalid, fetch: invalid };
    }
    const entry = raw as { api?: unknown; fetch?: unknown };
    return { api: parseProxySetting(entry.api), fetch: parseProxySetting(entry.fetch) };
  }
  const shared = parseProxySetting(raw);
  return { api: shared, fetch: shared };
}
