# Custom providers

Add a search, fetch or answer backend without touching this package: drop a module into `~/.pi/agent/webbox/providers/` and reference its name from `provider` in the config file. This is the developer contract; [providers.md](../providers.md) covers the built-in ones.

```ts
// ~/.pi/agent/webbox/providers/local.ts
export default {
  name: "local",
  label: "Local Search",
  connection: {
    apiKey: { required: true, env: ["LOCAL_SEARCH_KEY"] },
  },
  async search(query, { maxResults, signal, creds }) {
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
};
```

The default export is the provider; a CommonJS `module.exports = { … }` counts as the default. `defineProvider()` is an identity helper for editors that can resolve `pi-webbox` from the agent directory — the object is the same either way.

## The contract

| Field                         | Required   | Meaning                                                            |
| ----------------------------- | ---------- | ------------------------------------------------------------------ |
| `name`                        | yes        | The name config and the `web_search` `provider` parameter refer to |
| `label`                       | yes        | What `/webbox` and `/webbox status` print                          |
| `connection`                  | no         | What this provider needs, and where it may come from — see below   |
| `searchFeatures`              | no         | Which search filters the provider natively supports — see below    |
| `search(query, context)`      | any method | Returns `{ results: [{ title, url, snippet }] }`                   |
| `fetch(url, format, context)` | any method | Returns `{ text, title?, contentType?, contentLength? }`           |
| `answer(query, context)`      | any method | Returns `{ answer, citations: [{ url, title? }] }`                 |

A module that implements none of the methods is rejected. Which slots your module can fill follows from which methods it implements: a `search` provider is offered for the search slot, a `fetch` provider for the fetch slot, an `answer` provider for the answer slot, and implementing several makes it a candidate for each.

Each method takes the call's subject first — the query, or the URL and the `format` the model asked for — and one context object last:

```ts
search(query, { maxResults, recency, includeDomains, excludeDomains, signal, creds }): Promise<SearchResponse>
fetch(url, format, { signal, creds, fetchPage }): Promise<FetchResponse>
answer(query, { signal, creds }): Promise<AnswerResponse>
```

`creds` is `{ apiKey?, baseUrl?, headers? }`, resolved for the capability being built: a call builds your adapter once, for one tool, so `baseUrl` is that tool's endpoint even when you declared a separate one for the other. `apiKey` and `baseUrl` are resolved for that call through the same rules the built-in providers use: the environment variables you declare, then `apiKeys.<name>` / `baseUrls.<name>` in the config file, then a declared default. Your module never reads the config file or the environment itself — that is how `/webbox status` and the tools stay in agreement.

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

### What `fetch` must return

`{ text }` — with `title`, `contentType`, `contentLength`, `pageCount`, `originalContentType` and `finalUrl` if you have them. A response without `text` is a contract error naming your provider and the field. A module that implements `fetch` owns the answer for every URL the interceptors did not claim: when it rejects or returns nothing usable, the failure is reported as-is. `web_fetch` will not fetch the same URL again by default; a configured `provider.fetch` chain can try another listed provider on an eligible failure. Cached results and fallback orchestration remain outside the module contract.

#### Calling your own API

Use `globalThis.fetch`. Node's `fetch` is available to the module as-is, and the call's cancellation is `signal` — pass it along:

```ts
async fetch(url, format, { signal, creds }) {
  const res = await fetch(`${creds.baseUrl}/v1/extract`, {
    method: "POST",
    headers: { authorization: `Bearer ${creds.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ url }),
    signal,
  });
  if (!res.ok) throw new Error(`extract failed: ${res.status}`);
  const { text } = (await res.json()) as { text: string };
  return { text };
}
```

The extension injects no HTTP client of its own: a wrapper would add no policy the module could not apply itself, and would owe a public contract in exchange. Your requests are yours — they are not the path `web_fetch` uses for the model's URLs.

A user can configure request headers for your provider in `config.json`. The `api` map arrives as `creds.headers.api` for your own API calls, while the `target` map is applied for you to the pages `fetchPage()` fetches. `api` and `target` are kept apart, so a credential of yours never travels to the page. Each map is optional: `creds.headers` is absent when nothing is configured. See [configuration.md](../configuration.md#custom-request-headers).

Keep these points in mind:

- The snippet above assumes a declared `connection.baseUrl` (and `apiKey`) that `/webbox` has configured; `creds` only ever carries values you declared.
- `url` is request _data_ here — the model is asking your service to extract that page. To retrieve the page through this extension's guarded pipeline instead, use `fetchPage()` below.

#### Delegating the page to the built-in pipeline

`fetchPage(options?)` runs a request on the built-in `http` provider — the same guarded HTTP pipeline and text/Markdown conversion — so a module can add logic around it instead of reimplementing extraction:

```ts
async fetch(url, format, { fetchPage }) {
  return fetchPage();                                    // the built-in implementation, same URL and format
}

async fetch(url, format, { fetchPage }) {
  if (isApiUrl(url)) return callMyApi(url);
  return fetchPage();                                    // everything else: HTTP + conversion
}

async fetch(url, format, { fetchPage }) {
  // A different page, as Markdown, with one header of your own for this request.
  return fetchPage({ url: printableUrl(url), format: "markdown", headers: { Referer: url } });
}
```

| Option    | Default                        | What it does                                                                                                                                                 |
| --------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `url`     | this call's `url`              | The page to fetch, through the same guard                                                                                                                    |
| `format`  | this call's `format`           | `"text"`, `"markdown"` or `"raw"` — see [tools.md](../tools.md#web_fetch)                                                                                    |
| `headers` | none beyond the configured set | Extra headers for this request, merged over the provider's configured `target` ones, your value winning per name; scoped to the origin of the `url` you pass |

Cancellation is always this call's `signal`, so a delegation cannot outlive the tool call. Each hop receives only the `target` headers configured for the origin it lands on — never the `api` set, so delegating does not carry your configured credential to a page. What you pass applies to the page you asked for and, like the configured set, does not follow a redirect to another origin. A header name or value that cannot be sent throws `fetchPage: unusable request header "<name>"` instead of being dropped, and the old `fetchPage("markdown")` form throws its own error rather than losing its format: this is code, so it is a bug to fix, not a file to tolerate. Do not replace it with a bare `fetch(url)` when you want the page itself: that bypasses the guard built for these URLs and skips conversion.

### Search filters

`web_search` passes `recency` (`"day"`, `"week"`, `"month"` or `"year"`), `includeDomains` and `excludeDomains` in the search context only when the model supplied them. Declare the filters your provider natively implements; an undeclared filter is rejected before your `search` method runs instead of being silently ignored:

```ts
export default {
  name: "my-search",
  label: "My Search",
  searchFeatures: { recency: true, includeDomains: true, excludeDomains: true },
  async search(query, { recency, includeDomains, excludeDomains, signal }) {
    // map only the filters you declared to your API's native parameters
  },
};
```

Omit `searchFeatures` if your provider supports no filters. Built-in providers follow the same declaration rule.

### What `search` must return

The search result is checked when your method resolves, before it reaches the tool: `{ results: [...] }` with an array of `{ title, url, snippet }` strings. An empty array is a valid answer — it becomes "No results found". Anything else (a missing `results`, `null`, a wrong type) is a contract error naming your provider and the offending field; the payload is never echoed back. A rejected request is an execution failure and is reported as one — the module's own error message is what surfaces.

Any single method alone is a legal provider: only `search` is a search provider, only `fetch` a fetch provider, only `answer` an answer provider, and a module may implement any combination. The config must name a provider that has the slot's capability: picking one that does not is a slot error reported by `/webbox status`, and that tool is not registered.

`search` and `fetch` are called with your provider object as `this`, so a plain object can read its own fields, and a class instance's prototype methods — private fields included — work as written.

A `name` with surrounding whitespace is trimmed before it reaches config keys or the picker.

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
- A module that fails to import, does not export an object, is missing `name` or `label`, implements no capability, or reuses a name that is already taken is **skipped** and recorded. `/webbox status` lists it with the reason; the tools keep working with everything else.

```
Skipped provider modules:
  broken.ts: import failed
```

## Trust

Provider modules run in-process with the same privileges as the extension: they can read files, environment variables and the network. Only put code there that you would run anyway. Nothing in `~/.pi/agent/webbox/` is picked up by Pi's own extension discovery, so this loader is the only path that executes it.

`answer(query, context)` makes the module usable by `web_answer`. It returns `{ answer, citations }` — the same shape the built-in answer providers return, checked the same way — and receives `context.creds`, so a module that declares a key or a base URL is configured exactly like one that searches or fetches. Its `connection` may name `answer` in a per-capability `baseUrl` declaration, which `/webbox config` then prompts for and stores under `baseUrls.<name>.answer`.
