# Configuration reference

Where the config file lives, every key it accepts, how malformed values are handled, and the full `/webbox` command surface.

## File location

```
~/.pi/agent/webbox/config.json
```

The path is derived from Pi's agent directory, so `PI_CODING_AGENT_DIR` (or `pi --agent-dir <dir>`) moves it along with the rest of Pi's state: the file becomes `<agent-dir>/webbox/config.json`.

Two deliberate limits:

- **Global only.** There is no project-level layer. The file holds provider API keys, and a `<project>/.pi/` layer is a directory people commit. Set the provider's key environment variable instead when a per-project key is needed — environment variables already win over this file.
- **Not inside `extensions/`.** `<agent-dir>/extensions/` is Pi's extension discovery directory; a module dropped there can be executed by Pi itself. `webbox/` is not scanned, so nothing in it runs unless this extension loads it — which it does for `providers/`, on purpose. See [custom-providers.md](custom-providers.md).

The file is written with mode `0o600` (user read/write only). The chmod is best-effort: some filesystems ignore it, and it never gates whether the save succeeded. When the write itself fails, `/webbox` says so explicitly rather than claiming a save:

```
Failed to save web search config to ~/.pi/agent/webbox/config.json — disk write failed
```

## Keys

| Key                                | Type                            | Default                                        | What it does                                                                                                                                                                                           |
| ---------------------------------- | ------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `provider`                         | `string \| { search?, fetch? }` | `search`: `"brave"`, `fetch`: `"http"`         | Backend per tool: a string is a shared choice; an object names each slot, where an omitted field takes its default and `null` disables that tool — see [providers.md](providers.md#provider-selection) |
| `apiKeys`                          | `Record<string, string>`        | `{}`                                           | Per-provider key map, keyed by provider name                                                                                                                                                           |
| `baseUrls`                         | `Record<string, string>`        | `{}`                                           | Base URL per provider; only consulted for providers that declare one (`searxng`, `ollama`, or a module that does)                                                                                      |
| `guidance.search.promptSnippet`    | string                          | `"Search the web for up-to-date information"`  | One-line description the model sees for `web_search`                                                                                                                                                   |
| `guidance.search.promptGuidelines` | string[]                        | 5 built-in lines                               | Usage rules the model sees for `web_search`                                                                                                                                                            |
| `guidance.fetch.promptSnippet`     | string                          | `"Fetch and read content from a specific URL"` | One-line description the model sees for `web_fetch`                                                                                                                                                    |
| `guidance.fetch.promptGuidelines`  | string[]                        | 4 built-in lines                               | Usage rules the model sees for `web_fetch`                                                                                                                                                             |
| `guidance.<slot>.description`      | string                          | one built-in line per tool                     | The tool's `description` — the paragraph the model reads before the parameters                                                                                                                         |
| `interceptors.github`              | `boolean \| object`             | absent → disabled                              | GitHub URL interceptor opt-in — see [github-interceptor.md](github-interceptor.md)                                                                                                                     |

Every key is optional, and unknown keys round-trip untouched — the file is never rewritten to drop fields it does not recognise.

## Failure behaviour

The whole file degrades to an empty config rather than crashing the session when it is missing, is not valid JSON, or is a directory. A schema violation degrades per field: only the offending paths are dropped for the session (an empty config remains the floor when nothing salvageable is left).

Guidance validation is independently fail-soft: an empty string, a wrong type, or an empty array in any `promptSnippet` / `promptGuidelines` / `description` field silently falls back to the built-in default for that field alone. The other fields are unaffected.

## Executor guidance overrides

`promptSnippet` and `promptGuidelines` control what the model is told about each tool. The keys are the two slots, `guidance.search` and `guidance.fetch`, matching the `provider` key's own slot names.

```json
{
  "provider": "exa",
  "apiKeys": {
    "exa": "sk-...",
    "brave": "sk-..."
  },
  "interceptors": {
    "github": true
  },
  "guidance": {
    "search": {
      "promptSnippet": "Search the web for current docs and library versions",
      "promptGuidelines": [
        "Only call web_search when training-data answers may be stale.",
        "Always include a Sources: section with markdown hyperlinks."
      ]
    },
    "fetch": {
      "promptSnippet": "Fetch a specific URL and read its content"
    }
  }
}
```

Each field is independent: omit one and its built-in default is kept.

**Guidance is read once, at registration time**, so guidance edits take effect on the next Pi session start. Provider and key config, by contrast, is re-read on every tool call — switching provider or key needs no restart.

## `/webbox`

| Command             | What it does                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `/webbox`           | The two bound providers, the config path, and the command list. Read-only                 |
| `/webbox status`    | The full report — see below                                                               |
| `/webbox config`    | Pick a provider per tool and enter its fields                                             |
| `/webbox providers` | Every provider this load can offer: its capabilities, and what its connection still needs |
| `/webbox help`      | The command list and when a save takes effect                                             |

Only `config` ever changes anything; the other four read and report. `config` is also the only one that needs a dialog, so without one it says so. Their output travels through the command notification channel, which non-interactive sessions have nowhere to show. An unknown subcommand, or an argument a subcommand does not take, prints the usage line and stops there — a typo never starts a configuration flow.

### `/webbox config`

Asks for a provider per tool — search first, then fetch. Each prompt lists the slot's current provider first, then `(disabled)`, then the rest, and lists only providers that can serve that slot (so the built-in `http` provider is what "fetch" offers for plain HTTP). A provider is marked `(configured)` when its declaration is satisfied, or with what it still needs (`(no API key)`, `(no base URL)`) otherwise; pressing Enter keeps the current value. Picking the same provider for both slots asks for its fields once.

What it then asks for comes from the provider's declaration, in this order: base URL, then API key. Three answers are distinct — **empty** keeps the stored value, **a single `-`** clears it, and **cancelling** (Esc) abandons the save. A field whose value comes from an environment variable is reported instead of asked for, because a value typed here would be shadowed by that variable. A provider whose required field is still missing is saved anyway with an error line naming it; the tool reports the same gap before it calls the provider.

Disabling both slots is allowed: the save writes `{"search": null, "fetch": null}`, neither tool is registered on the next load, and `/webbox config` is the only way back — that is what it is for. Only an explicit `null` disables a slot; an omitted field means "default", which is why `/webbox config` always writes both.

A save that would change the registered tool set cannot unregister anything, so `/webbox` says so instead of pretending:

```
Saved: search = Tavily, fetch = disabled to ~/.pi/agent/webbox/config.json. Restart Pi for the tool set to change
```

Without an interactive session it reports that it needs one, and points at `/webbox status`.

### `/webbox status`

Prints the resolved configuration without changing anything:

- the config file path in use
- one line per tool: its provider and the tier that decided it — `config`, `default`, or `fallback` with the name it fell back from — or `disabled (set to null)` / `invalid (<reason>)` when no provider serves it
- `in effect now:` and `on next load:` lines when the file and this session disagree — a save that changes which tools exist, or an edit made outside `/webbox`, only lands on the next load. Each line reads `search = <provider>, fetch = <provider>`, with `(not registered)` for a tool this session does not have
- which provider modules were skipped, and why
- one line per provider that declares a connection: its API key and base URL as resolved, each with the tier that supplied it (`env`, `config`, `default` or `unset`), plus the fields it is still missing. A key is shown as its first four characters, `...`, last four; 12 characters or fewer are masked whole as `***`. A base URL is reported as a state — `set`, `unset` or `invalid` — never as the value, which can carry credentials in its userinfo or query string
- a `URL interceptors:` block reporting the GitHub interceptor's state

## Environment variables

| Variable                                                                                                                                                                                                       | Effect                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY`, `SERPER_API_KEY`, `EXA_API_KEY`, `YOUCOM_API_KEY` (or `YDC_API_KEY`), `JINA_API_KEY`, `FIRECRAWL_API_KEY`, `PERPLEXITY_API_KEY`, `SEARXNG_API_KEY`, `OLLAMA_API_KEY` | Per-provider keys; win over `apiKeys.<provider>`                                          |
| `SEARXNG_URL`, `OLLAMA_HOST`                                                                                                                                                                                   | Self-hosted base URLs; win over `baseUrls.<provider>`                                     |
| `GITHUB_TOKEN`                                                                                                                                                                                                 | Read only to display it masked in `/webbox status`; GitHub auth itself flows through `gh` |

All values are trimmed, so an empty or whitespace-only variable counts as unset.
