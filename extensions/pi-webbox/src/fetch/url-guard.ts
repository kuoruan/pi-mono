/**
 * The `web_fetch` outbound target guard.
 *
 * The guard covers the URL (scheme + literal-address class), the name it resolves to (every answer
 * must be a public address), and every redirect hop (a host that passed may not bounce the request
 * to one that would not). Separate them and the holes come back — a private literal behind a mapped
 * IPv6 address, a public name pointing at 169.254.169.254, or a 302 to loopback.
 *
 * The guard's answers are binding only together with `transport.ts`:
 * each request gets its own undici agent whose `connect.lookup` can answer
 * with the validated addresses and nothing else. Only a local retrieval — the
 * `http` provider, or a module's `fetchPage()` — goes through that pair: a
 * vendor's own `fetch` hands the URL to the vendor, and the GitHub interceptor
 * talks to github.com through `gh`/`git`, so for those the guard is an
 * entry-point check.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { FetchError, invalidRequestError } from "#src/support/errors.ts";
import { isHttpScheme, normalizeHostname, parseUrl } from "#src/support/url.ts";
import { isNullOrUndef } from "#src/support/values.ts";

/** Resolves a hostname to its addresses; injectable so tests stay offline. */
export type ResolveHost = (hostname: string) => Promise<string[]>;

function parseIpv4(hostname: string): [number, number, number, number] | null {
  const match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const [, first, second, third, fourth] = match;
  if (
    isNullOrUndef(first) ||
    isNullOrUndef(second) ||
    isNullOrUndef(third) ||
    isNullOrUndef(fourth)
  ) {
    return null;
  }
  const octets: [number, number, number, number] = [
    Number(first),
    Number(second),
    Number(third),
    Number(fourth),
  ];
  return octets.some((octet) => octet > 255) ? null : octets;
}

/** Blocked IPv4 ranges as `[network, prefix length]`, in network byte order. */
const BLOCKED_IPV4_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], // this-host 0.0.0.0/8
  [0x0a000000, 8], // RFC1918 10.0.0.0/8
  [0x7f000000, 8], // loopback 127.0.0.0/8
  [0x64400000, 10], // CGNAT 100.64.0.0/10
  [0xa9fe0000, 16], // link-local 169.254.0.0/16 (cloud metadata lives here)
  [0xac100000, 12], // RFC1918 172.16.0.0/12
  [0xc0a80000, 16], // RFC1918 192.168.0.0/16
  [0xc0000000, 24], // 192.0.0.0/24
  [0xc0000200, 24], // TEST-NET-1 192.0.2.0/24
  [0xc6120000, 15], // benchmarking 198.18.0.0/15
  [0xc6336400, 24], // TEST-NET-2 198.51.100.0/24
  [0xcb007100, 24], // TEST-NET-3 203.0.113.0/24
  [0xe0000000, 3], // multicast + reserved 224.0.0.0/3
];

/**
 * Whether an IPv4 address is one `web_fetch` must not reach.
 *
 * Spelled out as ranges rather than `node:net`'s `BlockList` on purpose: the
 * list would need the same number of `addSubnet` calls, and it disagrees with
 * this code where the boundaries actually matter — it reads `010.0.0.1` as
 * "not an address" (so the name would go to DNS and be accepted) and does not
 * classify IPv4-compatible `::10.0.0.1`, only mapped `::ffff:10.0.0.1`. Those
 * cases are pinned in `tests/url-guard.test.ts`.
 *
 * @param octets - The four octets.
 * @returns Whether the address is loopback, private, link-local, reserved or
 *   a test/benchmark range.
 */
function isBlockedIpv4(octets: [number, number, number, number]): boolean {
  const address = ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
  return BLOCKED_IPV4_RANGES.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    const masked = (address & mask) >>> 0;
    return masked === network;
  });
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
  const head = expandIpv6Part(halves[0]);
  const tail = halves.length === 2 ? expandIpv6Part(halves[1]) : [];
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
  const [first] = groups;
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
    const [, , , , , , v6 = 0, v7 = 0] = groups;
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
 * and not a non-public literal or name.
 *
 * Runs before the provider is resolved, so a bad URL never depends on (or leaks
 * through) provider configuration.
 *
 * @param raw - The URL the model asked for.
 * @returns The parsed URL.
 * @throws Error naming what was refused.
 */
export function parseAndAssertHttpUrl(raw: string): URL {
  const parsed = parseUrl(raw);
  if (!parsed) throw invalidRequestError(`Invalid URL: ${raw}`);
  if (!isHttpScheme(parsed.protocol)) {
    throw invalidRequestError(
      `Unsupported URL protocol: ${parsed.protocol}. Only http and https are supported.`,
    );
  }
  if (parsed.username || parsed.password) {
    // Native fetch refuses URLs with credentials; node:http would turn them
    // into a Basic Authorization header. Keep the refusal.
    throw invalidRequestError(`Credentials in the URL are not supported: ${parsed.host}`);
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new FetchError(
      "guard-refused",
      `Refusing to fetch non-public address: ${parsed.hostname}`,
    );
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
  const records = await lookup(hostname, { all: true, verbatim: true });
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
    throw new FetchError("retryable-network", `Could not resolve host: ${parsed.hostname}`);
  }
  if (
    addresses.length === 0 ||
    addresses.some((address) => isIP(address) === 0 || isBlockedHost(address))
  ) {
    throw new FetchError(
      "guard-refused",
      `Refusing to fetch ${parsed.hostname}: it resolves to a blocked address`,
    );
  }
  return { url: parsed, addresses };
}
