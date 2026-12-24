# Provider modules

Add a search, fetch or answer provider without touching this package: drop a module into `~/.pi/agent/webbox/providers/` and reference its name from `provider` in the config file. This is the developer contract; [providers.md](../providers.md) covers the built-in providers.

```ts
// ~/.pi/agent/webbox/providers/local.ts
import { defineProvider } from "pi-webbox";

export default defineProvider({
  name: "local",
  label: "Local Search",
  connection: {
    apiKey: { required: true, env: ["LOCAL_SEARCH_KEY"] },
  },
  search: {
    async run(query, { maxResults, signal, creds }) {
      const res = await fetch(`https://search.internal/v1?q=${encodeURIComponent(query)}`, {
        headers: { Authorization: `Bearer ${creds.apiKey}` },
        signal,
      });
      const body = (await res.json()) as {
        hits: Array<{ title: string; url: string; text: string }>;
      };
      return {
        results: body.hits.slice(0, maxResults).map((hit) => ({
          title: hit.title,
          url: hit.url,
          snippet: hit.text,
        })),
      };
    },
  },
});
```

The default export is the provider; a CommonJS `module.exports = { … }` counts as the default. `defineProvider()` is an identity helper for editors that can resolve `pi-webbox` from the agent directory — the object is the same either way.

`maxResults` is the caller's requested count. The tool trims each response to it, but a provider should still pass the limit to its API where supported to avoid fetching extra rows.

## The contract

| Field        | Required | Meaning                                                                                                                                                             |
| ------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`       | yes      | The name config and the `provider` parameter refer to                                                                                                               |
| `label`      | yes      | Display name used in the picker, saved messages, progress text and answer notices                                                                                   |
| `connection` | no       | What this provider needs, and where it may come from — see below                                                                                                    |
| `headers`    | no       | Which configured header halves this provider reads — `{ api?, target? }`                                                                                            |
| `options`    | no       | String options this provider declares, each with optional `env` variables and a `default` — see below                                                               |
| `search`     | any op   | `{ filters?: { supportedKeys, validate? }, run(query, context) }` returning `{ results: [{ title, url, snippet }] }`                                                |
| `fetch`      | any op   | `{ run(url, format, context) }` returning a `FetchResponse`, or `{ maxBatch, runMany(urls, context) }` returning one URL-keyed `FetchItemOutcome` per requested URL |
| `answer`     | any op   | `{ run(query, context) }` returning `{ answer, citations: [{ url, title? }] }`                                                                                      |

A module that declares no operation is rejected. Which slots your module can fill follows from which operations it declares: a `search` operation is offered for the search slot, a `fetch` operation for the fetch slot, an `answer` operation for the answer slot, and declaring several makes it a candidate for each.

The operations are plain declarations, not methods. The loader reads and snapshots each operation's fields once at load — `run`, `filters`, `runMany`, `maxBatch` and `quality` as applicable — and binds its functions to the exported provider as `this`, so a plain object can read its own fields and a class instance's private fields and prototype methods work as written.

Each call receives `creds` (`{ apiKey?, baseUrl?, headers? }`), `runtime` (the load's page fetcher and proxy setting), and `options` (the declared string options resolved for this provider). `creds` is resolved for the capability being built: a call prepares your adapter once, for one tool, so `baseUrl` is that tool's endpoint even when you declared a separate one for the other. `apiKey`, `baseUrl` and `options` resolve through the same environment, config and default rules the built-in providers use. Your module never reads the config file or the environment itself — that is how `/webbox status` and the tools stay in agreement.

### Declaring a connection

`connection` is the one place that says what your provider needs. Everything that reads credentials reads it: the `/webbox config` prompts, the picker's readiness markers, `/webbox status`, and the check that runs before your provider is called.

```ts
connection?: {
  apiKey?: { required: boolean; env?: readonly string[] };
  // One declaration for every capability, or one per capability when your endpoints
  // are separate instances.
  baseUrl?:
    | { required: boolean; env?: readonly string[]; default?: string }
    | {
        search?: { required: boolean; env?: readonly string[]; default?: string };
        fetch?: { required: boolean; env?: readonly string[]; default?: string };
        answer?: { required: boolean; env?: readonly string[]; default?: string };
      };
}
```

The single-object form is the shorthand and the usual one: an empty `creds.baseUrl` means the declaration gave no URL for the tool being built.

- **Absent field means unsupported.** Without `connection.apiKey` your provider is never prompted for a key and never receives one; without `connection.baseUrl` it is never prompted for a URL and `creds.baseUrl` is `undefined`. The same holds per capability: a `baseUrl.fetch` entry leaves search with `undefined`, and it is never prompted for a search URL.
- **The capability keys pick the form.** A `search`, `fetch` or `answer` key makes it a split declaration; without one it is the shared object, and a missing `required` is reported as exactly that. Mixing the forms is rejected: `connection.baseUrl must not mix a shared declaration with per-capability ones`.
- **Split the declaration only when the endpoints are different services.** The per-capability entries are prompted, stored (`baseUrls.<name>.answer`) and reported separately, which is noise for a provider whose endpoints are the same host. `/webbox config` asks for the capabilities the chosen slots use, while `/webbox status` reports every declared one.
- **`env` is an ordered list.** The first variable holding a non-empty value wins, then the config file, then `default`. Declare several when a vendor renamed its variable; `env` is not a fallback chain in any other sense.
- **`required: true` is checked before your provider is called**, so a missing key is reported as `Provider "<name>" needs an API key (set KEY_ENV). Run /webbox config to configure it.` instead of an opaque authentication failure.
- **`default` counts as satisfied.** A provider with a default base URL works with no setup at all.

### Declaring provider options

`options` is the one place that declares string settings a provider reads at call time. Each option may name environment variables and a default; the first non-empty environment variable wins, then `options.<provider>.<option>` in the config file, then `default`:

```ts
options?: Readonly<
  Record<string, { env?: readonly string[]; default?: string }>
>;
```

```ts
export default defineProvider({
  name: "local",
  label: "Local Search",
  options: {
    model: { env: ["LOCAL_SEARCH_MODEL"], default: "local-1" },
  },
  search: {
    async run(query, { options, signal }) {
      const res = await fetch(
        `https://search.internal/v1?q=${encodeURIComponent(query)}&model=${encodeURIComponent(options.model)}`,
        { signal },
      );
      // ...
    },
  },
});
```

Only declared options are resolved and placed in `context.options`; an unresolved option is omitted, and an undeclared key in the config file is not injected. Values are strings, trimmed by the same rules as credentials. `/webbox config` does not prompt for them; edit `config.json` or set the declared environment variable. `/webbox status` reports each declared option with its value and source (`env`, `config`, `default` or `unset`).

### Search operations and filters

`web_search` passes `recency` (`"day"`, `"week"`, `"month"` or `"year"`), `includeDomains`, `excludeDomains`, `language` (two-letter ISO 639-1 code preference) and `region` (two-letter ISO 3166-1 alpha-2 code) in `context.filters` only when the model supplied them; otherwise `context.filters` is `{}`. The context's filter values are a fresh copy for each provider call, so mutating them does not affect other providers in a chain. Declare the filters your search operation natively implements and enforce vendor-specific constraints before any request is sent:

```ts
export default {
  name: "my-search",
  label: "My Search",
  search: {
    filters: {
      supportedKeys: ["recency", "includeDomains", "excludeDomains", "language", "region"],
      validate(filters) {
        if (filters.includeDomains?.length && filters.excludeDomains?.length) {
          return "cannot use include_domains and exclude_domains together.";
        }
        return undefined;
      },
    },
    async run(query, { filters, signal }) {
      const { recency, includeDomains, excludeDomains, language, region } = filters;
      // map only the filters you declared to your API's native parameters
    },
  },
};
```

`filters.supportedKeys` is a non-empty array of distinct filter keys from `recency`, `includeDomains`, `excludeDomains`, `language` and `region`. An undeclared filter is rejected before `run` executes with `Provider "<name>" does not support <field> filtering.` instead of being silently ignored. Omit `filters` if your provider supports none.

`filters.validate(filters)` runs synchronously during preflight with a fresh copy after the generic support check. Return `undefined` to allow the request, or a string reason to reject it as an invalid request before any request is sent; the host prefixes the reason with `Provider "<name>" `. A return value other than a string or `undefined`, a thrown error, or an asynchronous result is a contract error. `this` is bound to the exported provider, and the policy's `supportedKeys` are snapshotted at load. Built-in providers follow the same declaration rule.

The search result is checked when `run` resolves, before it reaches the tool, but only the first `max_results` rows are validated and returned; malformed rows beyond that limit are ignored. The retained prefix must be `{ results: [...] }` with an array of `{ title, url, snippet }` strings. An empty array is a valid answer — it becomes "No results found". Anything else in the retained prefix (a missing `results`, `null`, a wrong type) is a contract error naming your provider and the offending field; the payload is never echoed back. A rejected request is an execution failure and is reported as one — the module's own error message is what surfaces.

### Fetch operations

A fetch operation has two shapes. A native multi-URL provider declares `maxBatch` (a positive safe integer) and implements `runMany`, receiving a chunk of at most that many requested URLs:

```ts
export default defineProvider({
  name: "my-fetch",
  label: "My Fetch",
  connection: { apiKey: { required: true, env: ["MY_FETCH_KEY"] } },
  fetch: {
    maxBatch: 4,
    async runMany(urls, { format, signal, creds, fetchPage }) {
      // Call your API with the URLs, then map its rows back by the exact requested URL.
      return urls.map((url) => ({ ok: true, url, response: { text: await extract(url) } }));
    },
  },
});
```

A provider that only fetches one URL at a time implements `run(url, format, context)` instead; the host runs it with `maxBatch: 1`:

```ts
export default defineProvider({
  name: "my-single-fetch",
  label: "My Single URL Fetch",
  fetch: {
    async run(url, format, { creds, signal, fetchPage }) {
      return fetchPage(url, { format });
    },
  },
});
```

`context` contains `format` (`"text"`, `"markdown"` or `"raw"`, also passed as `format` for the single-URL shape), the call's `signal`, this call's `creds`, `runtime`, `options`, and `fetchPage`. Both shapes return outcomes: `runMany` returns `Promise<readonly FetchItemOutcome[]>` for its chunk, while `run` returns one `Promise<FetchResponse>`. An operation may also declare `quality(response, { url, format })`; it returns an error string when a response is too poor to accept and the host runs it only when a fallback chain is configured. The outcome shape is:

```ts
type FetchItemOutcome =
  | { ok: true; url: string; response: FetchResponse }
  | { ok: false; url: string; error: unknown };
```

Return one outcome for every URL in `urls`, in any order. Each outcome's `url` must be the exact requested URL, never a redirect or final URL; redirects belong only in `response.finalUrl`. The loader snapshots and validates the operation shape; the host validates the returned envelope and each `FetchResponse` (`text` required; optional `title`, `contentType`, `contentLength`, `pageCount`, `originalContentType`, `finalUrl`, `binary`) through the shared validator and rejects malformed outcomes as a contract error.

A vendor-reported per-URL failure is an `{ ok: false, url, error }` outcome, not a thrown error. If a constraint excludes part of the chunk before sending, return `ok: false` for those URLs with an `invalid-request` `FetchError` and send only the remaining subset; still include the excluded outcomes if the vendor call for the subset later fails. Reject the whole promise only for whole-call failures (authentication, quota, transport, invalid whole request, malformed vendor response) or cancellation. One provider must never replay or fall back internally, and never consults host cache, metadata or other providers.

The host owns interception, cache lookup and storage, provider-chain fallback, chunking and concurrency. A cache hit or an interceptor skips your operation entirely; eligible failures advance per URL to the next candidate in a configured chain. Return a `FetchError` with an explicit category when you know one (for example `invalid-request` for a bad URL or `retryable-http` from `classifyHttpStatus`); an unclassified error is treated as `provider-error`. A `cancelled` outcome aborts the whole tool call.

#### Calling your own API

Use `globalThis.fetch`. Node's `fetch` is available to the module as-is, and the call's cancellation is `signal` — pass it along:

```ts
fetch: {
  maxBatch: 4,
  async runMany(urls, { signal, creds }) {
    const res = await fetch(`${creds.baseUrl}/v1/extract`, {
      method: "POST",
      headers: { authorization: `Bearer ${creds.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ urls }),
      signal,
    });
    if (!res.ok) throw new Error(`extract failed: ${res.status}`);
    const body = (await res.json()) as { pages: Record<string, string> };
    return urls.map((url) =>
      body.pages[url] === undefined
        ? { ok: false, url, error: new Error("missing page") }
        : { ok: true, url, response: { text: body.pages[url] } },
    );
  },
},
```

The extension injects no HTTP client of its own: a wrapper would add no policy the module could not apply itself, and would owe a public contract in exchange. Your requests are yours — they are not the path `web_fetch` uses for the model's URLs.

A user can configure request headers for your provider in `config.json`. The `api` map arrives as `creds.headers.api` for your own API calls, while the host applies the `target` map to pages `fetchPage` fetches. `api` and `target` are kept apart, so your API credential never travels to the page. Each map is optional: `creds.headers` is absent when nothing is configured. See [configuration.md](../configuration.md#custom-request-headers).

Keep these points in mind:

- The snippet assumes a declared `connection.baseUrl` (and `apiKey`) that `/webbox` has configured; `creds` only ever carries values you declared.
- A URL inside `urls` is request _data_ here — the model is asking your service to extract that page. To retrieve a page through this extension's guarded pipeline instead, use `fetchPage` below.

#### Delegating the page to the built-in pipeline

`fetchPage(url, options?)` runs one request on the built-in `http` provider — the same guarded HTTP pipeline and text/Markdown conversion — so a module can add logic around it instead of reimplementing extraction:

```ts
fetch: {
  maxBatch: 4,
  async runMany(urls, { fetchPage }) {
    const outcomes = [];
    for (const url of urls) {
      if (isApiUrl(url)) {
        outcomes.push({ ok: true, url, response: await callMyApi(url) });
      } else {
        outcomes.push({ ok: true, url, response: await fetchPage(url) });
      }
    }
    return outcomes;
  },
},
```

The target is explicit because a batch call has no single current URL. `url` must be a valid `http://` or `https://` URL; `options.format` defaults to the call's format, and `options.headers` adds headers for this request, merged over the provider's configured `target` headers for that URL's origin.

```ts
// A different page, as Markdown, with one header of your own for this request.
await fetchPage(printableUrl(url), { format: "markdown", headers: { Referer: url } });
```

A binary response arrives as `FetchResponse.binary` with an empty `text`; return it unchanged and `web_fetch` saves the bytes and reports `details.savedPath`.

Cancellation is always this call's `signal`, so a delegation cannot outlive the tool call. Each hop receives only the `target` headers configured for the origin it lands on; the `api` set is never sent, so delegating does not carry your credential to a page. Headers you pass apply only to the page you asked for and, like the configured `target` set, do not follow a redirect to another origin.

A header name or value that cannot be sent throws `fetchPage: unusable request header "<name>"` instead of being dropped. Pass a valid URL and, when needed, an options object; an invalid URL or non-object options throws a `TypeError`. Do not replace it with a bare `fetch(url)` when you want the page itself: that bypasses the guard built for these URLs and skips conversion.

### Answer operations

`answer` is `{ run(query, context) }` and makes the module usable by `web_answer`. It returns `{ answer, citations }` — the same shape the built-in answer providers return, checked the same way — and receives `context.creds` and `context.options`, so a module that declares a key, a base URL or an option is configured like one that searches or fetches. Its `connection` may name `answer` in a per-capability `baseUrl` declaration; `/webbox config` then prompts for it and stores it under `baseUrls.<name>.answer`.

## A name that is already taken

Built-in provider names are reserved, and so is the name of any module that loaded before yours. A module using one of them is **skipped** — it does not replace the built-in, and it does not shadow an earlier file:

```
Skipped provider modules:
  brave.ts: duplicate provider name "brave"
```

That is deliberate. A replacement would attach the built-in's credentials and setup prompts to an implementation that may expect different ones, and the change would be invisible in the config file. To use your own transport for a built-in's API, ship it under its own name (`brave-proxy`) and select `brave-proxy` in `/webbox`.

## Loading

- The directory is scanned once, at extension load. `.ts`, `.mts`, `.js` and `.mjs` are imported; `*.d.ts`, dotfiles, `_`-prefixed files and `node_modules` are not. Files load in filename order.
- Modules are TypeScript compiled at load by `jiti`, the same loader Pi uses for its own extensions, with the module cache off so an edited provider is re-read on the next load.
- Editing a provider takes effect at the next start; a module you delete stops being registered then too.
- A module that fails to import, does not export an object, is missing `name` or `label`, declares no operation, has an invalid operation (missing `run` or `runMany`, invalid `maxBatch`, invalid `filters` policy such as an empty/duplicate/unknown `supportedKeys` entry or non-function `validate`, non-function `quality`, invalid `options` declaration), or reuses a name that is already taken is **skipped** and recorded. `/webbox status` lists it with the reason; the tools keep working with everything else.

```
Skipped provider modules:
  broken.ts: import failed
```

## Trust

Provider modules run in-process with the same privileges as the extension: they can read files, environment variables and the network. Only put code there that you would run anyway. Nothing in `~/.pi/agent/webbox/` is picked up by Pi's own extension discovery, so this loader is the only path that executes it.
