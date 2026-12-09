/**
 * The `web_fetch` outbound target guard.
 *
 * One boundary, three layers: the URL (scheme + literal-address class), the
 * name it resolves to (every answer must be a public address), and every
 * redirect hop (a host that passed may not bounce the request to one that
 * would not). Separate them and the holes come back — a private literal
 * behind a mapped IPv6 address, a public name pointing at 169.254.169.254, or
 * a 302 to loopback.
 *
 * The guard's answers are binding only together with `transport.ts`:
 * each request gets its own undici agent whose `connect.lookup` can answer
 * with the validated addresses and nothing else. Only a local retrieval — the
 * `http` provider, or a module's `fetchPage()` — goes through that pair: a
 * vendor's own `fetch` hands the URL to the vendor, and the GitHub interceptor
 * talks to github.com through `gh`/`git`, so for those the guard is an
 * entry-point check.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

const SUPPORTED_HTTP_PROTOCOLS = new Set(["http:", "https:"]);

/** Resolves a hostname to its addresses; injectable so tests stay offline. */
export type ResolveHost = (hostname: string) => Promise<string[]>;

/**
 * A hostname as this module classifies it: `URL` keeps the brackets around an
 * IPv6 literal, so they come off, and case never reaches a comparison.
 *
 * Trailing dots are *not* removed here: dropping them is a decision each caller
 * makes for its own question — `isBlockedHost` treats `example.com.` as the same
 * name, while the address path keeps the name exactly as written so the socket
 * cannot be sent to a different one.
 *
 * @param hostname - The hostname as `URL` reports it.
 * @returns The unbracketed, lowercased hostname.
 */
export function normalizeHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

function parseIpv4(hostname: string): [number, number, number, number] | null {
  const match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const octets = match.slice(1, 5).map(Number);
  if (octets.some((octet) => octet > 255)) return null;
  return octets as [number, number, number, number];
}

/**
 * Whether an IPv4 address is one `web_fetch` must not reach.
 *
 * Spelled out as ranges rather than `node:net`'s `BlockList` on purpose: the
 * list would need the same number of `addSubnet` calls, and it disagrees with
 * this code where the two boundaries actually matter — it reads `010.0.0.1` as
 * "not an address" (so the name would go to DNS and be accepted) and does not
 * classify IPv4-compatible `::10.0.0.1`, only mapped `::ffff:10.0.0.1`. Both
 * are pinned in `tests/url-guard.test.ts`.
 *
 * @param octets - The four octets.
 * @returns Whether the address is loopback, private, link-local, reserved or
 *   a test/benchmark range.
 */
function isBlockedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true; // this-host, RFC1918, loopback
  if (a >= 224) return true; // multicast + reserved
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local (cloud metadata lives here)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
  if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  return false;
}

function expandIpv6Part(part: string): number[] | null {
  if (part === "") return [];
  const groups: number[] = [];
  for (const piece of part.split(":")) {
    const embedded = parseIpv4(piece);
    if (embedded) {
      groups.push((embedded[0] << 8) | embedded[1], (embedded[2] << 8) | embedded[3]);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/.test(piece)) return null;
    groups.push(Number.parseInt(piece, 16));
  }
  return groups;
}

function parseIpv6(hostname: string): number[] | null {
  if (hostname.includes("%")) return null; // zone id — not a boundary we can classify
  const halves = hostname.split("::");
  if (halves.length > 2) return null;
  const head = expandIpv6Part(halves[0] ?? "");
  const tail = halves.length === 2 ? expandIpv6Part(halves[1] ?? "") : [];
  if (!head || !tail) return null;
  const explicit = head.length + tail.length;
  if (halves.length === 1) return explicit === 8 ? head : null;
  if (explicit > 7) return null;
  return [...head, ...Array.from({ length: 8 - explicit }, () => 0), ...tail];
}

/**
 * Whether an IPv6 address is one `web_fetch` must not reach. Classified by byte
 * groups, not string prefixes, so a domain such as `fcc.gov` cannot be caught
 * by a `fc`-prefix test and a mapped IPv4 address cannot slip past.
 *
 * @param groups - The eight 16-bit groups.
 * @returns Whether the address is loopback, link-local, unique-local,
 *   site-local, multicast, or carries a blocked IPv4 address.
 */
function isBlockedIpv6(groups: number[]): boolean {
  const [first] = groups as [number];
  if (groups.every((group) => group === 0)) return true; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true; // ::1
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  // ::/96 (IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped) carry an IPv4 address.
  if (
    groups.slice(0, 5).every((group) => group === 0) &&
    (groups[5] === 0 || groups[5] === 0xffff)
  ) {
    const v6 = groups[6] as number;
    const v7 = groups[7] as number;
    return isBlockedIpv4([v6 >> 8, v6 & 0xff, v7 >> 8, v7 & 0xff]);
  }
  return false;
}

/**
 * Whether a hostname (literal or name) must not be fetched.
 *
 * Names are judged structurally only — `localhost`, its subdomains, `.local`
 * (mDNS). Whether a name resolves to a private address is
 * `assertFetchableUrl`'s job.
 *
 * @param hostname - The hostname as `URL` reports it; normalization happens here.
 * @returns Whether the hostname is refused on sight.
 */
export function isBlockedHost(hostname: string): boolean {
  const host = normalizeHostname(hostname).replace(/\.+$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local")) return true;
  if (host.includes(":")) {
    const groups = parseIpv6(host);
    return groups ? isBlockedIpv6(groups) : true;
  }
  const octets = parseIpv4(host);
  return octets ? isBlockedIpv4(octets) : false;
}

export function isIpLiteral(hostname: string): boolean {
  return parseIpv4(hostname) !== null || parseIpv6(hostname) !== null;
}
/**
 * Validates a `web_fetch` URL statically: parseable, http(s), credential-free,
 * and not a private/loopback literal or name.
 *
 * Runs before the provider is resolved, so a bad URL never depends on (or leaks
 * through) provider configuration.
 *
 * @param raw - The URL the model asked for.
 * @returns The parsed URL.
 * @throws Error naming what was refused.
 */
export function parseAndAssertHttpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (!SUPPORTED_HTTP_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Unsupported URL protocol: ${parsed.protocol}. Only http and https are supported.`,
    );
  }
  if (parsed.username || parsed.password) {
    // Native fetch refuses URLs with credentials; node:http would turn them
    // into a Basic Authorization header. Keep the refusal.
    throw new Error(`Credentials in the URL are not supported: ${parsed.host}`);
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new Error(`Refusing to fetch private/loopback address: ${parsed.hostname}`);
  }
  return parsed;
}

/**
 * The production resolver: every address a hostname answers with.
 *
 * @param hostname - The name to resolve, as written.
 * @returns The resolved addresses.
 */
export const systemResolveHost: ResolveHost = async (hostname) => {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
};

/** A URL cleared for the request, with the addresses its socket may connect to. */
export interface FetchTarget {
  url: URL;
  addresses: string[];
}

/**
 * Parses a URL, resolves its hostname, and returns the addresses the request
 * may connect to — refusing when any resolved address is private, loopback or
 * reserved.
 *
 * Called per redirect hop, before that hop's request is sent; the caller hands
 * `addresses` to the transport, so the connection cannot re-resolve to
 * something the guard never saw.
 *
 * @param raw - The URL of this hop.
 * @param resolveHost - The resolver; injectable so tests stay offline.
 * @returns The cleared URL and the addresses its socket may use.
 * @throws Error when the URL is invalid or resolves somewhere refused.
 */
export async function assertFetchableUrl(
  raw: string,
  resolveHost: ResolveHost = systemResolveHost,
): Promise<FetchTarget> {
  const parsed = parseAndAssertHttpUrl(raw);
  // Resolve the name exactly as it was written (trailing dot included): the
  // connection must not silently target a different name than the one checked.
  const literal = normalizeHostname(parsed.hostname);
  if (isIpLiteral(literal.replace(/\.+$/, ""))) {
    return { url: parsed, addresses: [literal] };
  }

  let addresses: string[];
  try {
    addresses = await resolveHost(literal);
  } catch {
    throw new Error(`Could not resolve host: ${parsed.hostname}`);
  }
  if (
    addresses.length === 0 ||
    addresses.some((address) => isIP(address) === 0 || isBlockedHost(address))
  ) {
    throw new Error(`Refusing to fetch ${parsed.hostname}: it resolves to a private address`);
  }
  return { url: parsed, addresses };
}
