# Outbound requests can go through a proxy, per path

## Status

Accepted.

## Context

Node's `fetch` ignores `HTTP_PROXY`/`HTTPS_PROXY`; it honors them only when the process is started with `NODE_USE_ENV_PROXY=1` or `--use-env-proxy`, and `fetch()` gained that in Node 22.21 / 24.0. Without that flag, requests on proxy-only networks can fail with `fetch failed`. `pi-webbox` reaches the network on paths that fail differently there:

- a provider's own API call, made with the host's `fetch` — fixable by the host's flag, but only if the host is started correctly;
- the built-in page pipeline, which passes its own undici `Agent` so the socket connects only to the addresses it validated — and an explicit dispatcher overrides whatever global proxy the host installed, so that path never uses a proxy.

Those paths also want different answers. A self-hosted SearXNG or Ollama sits on the internal network and must not be sent to the corporate proxy; a public page may be reachable only through it.

The page pipeline's guard has static checks (protocol, credentials, private literals), a resolve step that refuses private addresses, and address pinning at the socket. A proxy resolves the name itself, so resolution and pinning cannot hold through one.

## Decision

**`proxy` is configured per path**, `api` and `fetch`, each `"direct"`, `"env"` or an http(s) URL; a string value answers every path. The default is `direct` for each: nothing about a request changes unless the user writes the key, so an environment that happens to export `HTTPS_PROXY` keeps the guard it has today.

**`env` reads the environment only**: `HTTPS_PROXY`/`https_proxy` (falling back to `HTTP_PROXY` for an HTTPS request), `HTTP_PROXY`/`http_proxy`, and `NO_PROXY`/`no_proxy`. Operating-system settings, PAC files, `ALL_PROXY` and SOCKS are out of scope. `NO_PROXY` applies in every proxying mode, so a configured proxy does not swallow the internal hosts it was told to skip.

**Routing is per request and per redirect hop**, because a redirect can land on an exempted host. `routeFor` answers `direct` or the proxy that carries it; `direct` on the api path is the host's `fetch` as before, and a proxy on either path is undici's `ProxyAgent` from the undici this package depends on — a dispatcher built elsewhere is refused by the host's `fetch`.

**A proxied `fetch` hop keeps the static checks and gives up the rest.** A hop that goes through a proxy is parsed and checked for protocol, credentials and private literals; it is not resolved and not pinned, because either would describe a request the proxy makes differently. The alternative — refusing to route the page path at all — leaves the `http` provider and `fetchPage()` unusable in exactly the networks that need a proxy. A hop `NO_PROXY` exempts keeps resolving and pinning, so the guard is lost only where it cannot apply.

**Misconfiguration fails closed.** A value that is not `direct`, `env` or an http(s) URL leaves that path `invalid`: its requests fail with `Proxy is misconfigured: …`, and it is never treated as `direct`. `proxy` is therefore the one config key the loader schema leaves untyped — otherwise the per-field salvage would delete a wrongly typed value and turn it into `direct` — and an object naming a key other than `api` or `fetch` is invalid too. The published JSON Schema for editors still describes valid proxy shapes; its pattern is an approximation, and the loader's URL parser remains authoritative. The message never repeats the value: a proxy URL carries credentials. A proxy that cannot be reached fails the request instead of falling back to a direct connection.

**Nothing global is installed.** The extension never calls `setGlobalDispatcher`, so the host, other extensions, `git`/`gh`, and a provider module's own requests keep whatever they had. Shared proxy agents are per-URL singletons created on first use.

`/webbox status` reports each path's setting, naming the source rather than the address, and states what a proxied fetch gives up.

## Consequences

- A user who needs a proxy writes one key instead of relaunching the host with a Node flag. The `http` provider and `fetchPage()` work in proxy-only networks; before, they failed at connect time.
- The address guard is weaker for the hops that go through a proxy: a hostname that resolves to a private address reaches whatever the proxy can reach. This is the accepted cost of routing the page path, disclosed in the status report and in [configuration.md](../configuration.md#network-and-proxies). A deployment that cannot accept it leaves `fetch` at `direct`.
- A `direct` api path still inherits a proxy the host process installed for `fetch`; the docs say so. With `api: "env"` the extension decides instead, and that is the setting to use when the process-wide flag is not under the user's control.
- `NO_PROXY` matching is this package's own: `*`, hosts, domain suffixes and ports, not CIDR, and a scheme-bearing entry is not matched. It is documented rather than inferred from another tool's behavior.
- An `api` path under a proxy follows redirects through this package's own loop, so it caps redirects and forwards only the allowed headers across origins, where the host's `fetch` allows more hops and drops only `Authorization`. The stricter behavior applies, and only once a proxy is configured.
- The proxy URL is a credential: it can carry userinfo, so no report, error or tool output prints it.
- `fetch` and `api` take a config change at different times, matching what each already does: `fetch` is resolved when the extension loads (next load), while `api` is resolved per call, with the credentials.
