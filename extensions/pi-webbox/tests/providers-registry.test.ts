/**
 * Provider registry contract — the facts every other surface derives from.
 *
 * These pin what the built-in catalog promises: which providers exist, in what
 * order, what each one advertises, and that the public
 * `buildProvider(CATALOG, name, creds)` keeps producing the matching adapter.
 * They are deliberately independent of the production catalog's array (names
 * and order are written out here), so a reordering or a missing entry fails
 * instead of being blessed by iterating the same list twice.
 */

import { describe, expect, it } from "vitest";

import { loadProviderModules } from "#src/catalog/custom.ts";
import { BUILTIN_PROVIDERS, buildProvider } from "#src/catalog/registry.ts";
import { baseUrlDeclarationFor, baseUrlScopes } from "#src/config/base-urls.ts";
import { FASTCRW_DEFAULT_URL } from "#src/providers/fastcrw.ts";
import { FIRECRAWL_DEFAULT_URL } from "#src/providers/firecrawl.ts";
import { JINA_DEFAULT_READER_URL, JINA_DEFAULT_SEARCH_URL } from "#src/providers/jina.ts";
import { KIMI_DEFAULT_URL } from "#src/providers/kimi.ts";
import { MINIMAX_DEFAULT_URL } from "#src/providers/minimax.ts";
import { OLLAMA_DEFAULT_URL } from "#src/providers/ollama.ts";
import { SEARXNG_DEFAULT_URL } from "#src/providers/searxng.ts";
import { ZAI_DEFAULT_URL } from "#src/providers/zai.ts";
import { useProviderServer } from "#test/support/msw.ts";

const CATALOG = loadProviderModules({ builtin: BUILTIN_PROVIDERS });

// Provider adapters call the global `fetch`, which msw intercepts here.
const { stub } = useProviderServer();

const EXPECTED_ORDER = [
  "brave",
  "duckduckgo",
  "tavily",
  "serper",
  "exa",
  "youcom",
  "jina",
  "firecrawl",
  "fastcrw",
  "perplexity",
  "kagi",
  "parallel",
  "linkup",
  "searxng",
  "ollama",
  "deepseek",
  "kimi",
  "zai",
  "baidu",
  "doubao",
  "minimax",
  "grok",
  "gemini",
  // The plain-HTTP fetch provider, last: it is the default fetch slot, not a
  // search backend, so it must not disturb the search order above.
  "http",
];

describe("BUILTIN_PROVIDERS — the built-in catalog", () => {
  it("lists the built-in providers in registration order", () => {
    expect(BUILTIN_PROVIDERS.map((p) => p.name)).toEqual(EXPECTED_ORDER);
  });

  it("gives every provider a non-empty label distinct from its name", () => {
    for (const meta of BUILTIN_PROVIDERS) {
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.label).not.toBe(meta.name);
    }
  });

  it("keeps the declared env vars stable — they are the documented setup path", () => {
    expect(
      Object.fromEntries(BUILTIN_PROVIDERS.map((p) => [p.name, p.connection?.apiKey?.env?.[0]])),
    ).toEqual({
      brave: "BRAVE_SEARCH_API_KEY",
      tavily: "TAVILY_API_KEY",
      serper: "SERPER_API_KEY",
      exa: "EXA_API_KEY",
      youcom: "YOUCOM_API_KEY",
      jina: "JINA_API_KEY",
      firecrawl: "FIRECRAWL_API_KEY",
      fastcrw: "FASTCRW_API_KEY",
      perplexity: "PERPLEXITY_API_KEY",
      kagi: "KAGI_API_KEY",
      parallel: "PARALLEL_API_KEY",
      linkup: "LINKUP_API_KEY",
      ollama: "OLLAMA_API_KEY",
      deepseek: "DEEPSEEK_API_KEY",
      kimi: "MOONSHOT_API_KEY",
      zai: "ZAI_API_KEY",
      baidu: "QIANFAN_API_KEY",
      doubao: "DOUBAO_API_KEY",
      minimax: "MINIMAX_CODE_PLAN_KEY",
      grok: "XAI_API_KEY",
      gemini: "GEMINI_API_KEY",
    });
  });

  it("declares the self-hosted base URL only where it applies", () => {
    // One row per declared URL: `null` for the single-object shorthand, the
    // tool name for a provider whose endpoints are split.
    const declared = BUILTIN_PROVIDERS.flatMap((provider) => {
      const spec = provider.connection?.baseUrl;
      return baseUrlScopes(spec).map((scope) => {
        const declaration = baseUrlDeclarationFor(spec, scope);
        return [provider.name, scope ?? null, declaration?.env, declaration?.default];
      });
    });

    expect(declared).toEqual([
      // Registration order. Jina searches and reads through two services, so
      // each half takes its own URL.
      ["jina", "search", ["JINA_SEARCH_URL"], JINA_DEFAULT_SEARCH_URL],
      ["jina", "fetch", ["JINA_READER_URL"], JINA_DEFAULT_READER_URL],
      // Firecrawl's default is the cloud API, fastcrw's too; both serve search
      // and fetch from one instance, so one object covers both.
      ["firecrawl", null, ["FIRECRAWL_API_URL"], FIRECRAWL_DEFAULT_URL],
      ["fastcrw", null, ["FASTCRW_URL"], FASTCRW_DEFAULT_URL],
      ["searxng", null, ["SEARXNG_URL"], SEARXNG_DEFAULT_URL],
      ["ollama", null, ["OLLAMA_HOST"], OLLAMA_DEFAULT_URL],
      // Kimi and Z.AI are each served from two hosts whose paths match; the
      // international one is the default.
      ["kimi", null, ["KIMI_BASE_URL"], KIMI_DEFAULT_URL],
      ["zai", null, ["ZAI_BASE_URL"], ZAI_DEFAULT_URL],
      ["minimax", null, ["MINIMAX_BASE_URL"], MINIMAX_DEFAULT_URL],
    ]);
  });

  it("keeps youcom's YDC_API_KEY fallback in the declared env order", () => {
    const youcom = BUILTIN_PROVIDERS.find((p) => p.name === "youcom");
    expect(youcom?.connection?.apiKey?.env).toEqual(["YOUCOM_API_KEY", "YDC_API_KEY"]);
  });

  it("keeps minimax's vendor variable after the Token Plan one", () => {
    const minimax = BUILTIN_PROVIDERS.find((p) => p.name === "minimax");
    expect(minimax?.connection?.apiKey?.env).toEqual(["MINIMAX_CODE_PLAN_KEY", "MINIMAX_API_KEY"]);
  });

  it("accepts CRW's own key variable for fastcrw, after ours", () => {
    const fastcrw = BUILTIN_PROVIDERS.find((p) => p.name === "fastcrw");
    expect(fastcrw?.connection?.apiKey?.env).toEqual(["FASTCRW_API_KEY", "CRW_API_KEY"]);
  });

  it("declares exactly what each provider requires", () => {
    expect(
      Object.fromEntries(BUILTIN_PROVIDERS.map((p) => [p.name, p.connection?.apiKey?.required])),
    ).toEqual({
      brave: true,
      tavily: true,
      serper: true,
      exa: true,
      youcom: true,
      jina: true,
      firecrawl: true,
      fastcrw: true,
      perplexity: true,
      kagi: true,
      parallel: true,
      linkup: true,
      ollama: false,
      deepseek: true,
      kimi: true,
      zai: true,
      baidu: true,
      doubao: true,
      minimax: true,
      grok: true,
      gemini: true,
    });
  });
});

describe("buildProvider — the public construction seam", () => {
  const CREDS = { apiKey: "test-key", baseUrl: "http://selfhosted.test:9999" };

  // Written out per provider: the endpoint its adapter must actually issue the
  // search against, plus the smallest reply that endpoint's shape parses. A
  // name wired to the wrong adapter (or an endpoint that moved) fails here
  // without naming a class. The self-hosted pair answering the base URL the
  // credentials supplied is also what "the base URL reaches the adapter" means
  // observably, so those rows replace a baseUrl field probe.
  const SEARCH_WIRE: Record<string, { target: string; reply: unknown }> = {
    brave: {
      target: "https://api.search.brave.com/res/v1/web/search",
      reply: { web: { results: [] } },
    },
    duckduckgo: {
      target: "https://html.duckduckgo.com/html/",
      reply: `<html><body><div class="no-results">No results found</div></body></html>`,
    },
    tavily: { target: "https://api.tavily.com/search", reply: { results: [] } },
    serper: { target: "https://google.serper.dev/search", reply: { organic: [] } },
    exa: { target: "https://api.exa.ai/search", reply: { results: [] } },
    youcom: { target: "https://ydc-index.io/v1/search", reply: { results: { web: [] } } },
    // jina's search host is this call's base URL: the credentials reach it.
    jina: { target: "http://selfhosted.test:9999/q", reply: { data: [] } },
    firecrawl: {
      // Like fastcrw, it builds its endpoint from the credentials' base URL.
      target: "http://selfhosted.test:9999/v2/search",
      reply: { success: true, data: { web: [] } },
    },
    fastcrw: {
      // The credentials handed to every row carry a base URL; this provider
      // builds its endpoint from it.
      target: "http://selfhosted.test:9999/v1/search",
      reply: { success: true, data: [] },
    },
    perplexity: { target: "https://api.perplexity.ai/search", reply: { results: [] } },
    kagi: { target: "https://kagi.com/api/v1/search", reply: { data: { search: [] } } },
    parallel: { target: "https://api.parallel.ai/v1/search", reply: { results: [] } },
    linkup: { target: "https://api.linkup.so/v1/search", reply: { results: [] } },
    searxng: { target: "http://selfhosted.test:9999/search", reply: { results: [] } },
    ollama: { target: "http://selfhosted.test:9999/api/web_search", reply: { results: [] } },
  };

  it.each(Object.entries(SEARCH_WIRE))(
    "builds a %s adapter that searches its own endpoint",
    async (name, { target, reply }) => {
      const sent = stub(
        () => true,
        () =>
          new Response(typeof reply === "string" ? reply : JSON.stringify(reply), {
            status: 200,
          }),
      );
      const provider = buildProvider(CATALOG, name, CREDS);

      expect(provider.name).toBe(name);
      if (!("search" in provider)) throw new Error(`${name} must expose search()`);
      await provider.search("q", { maxResults: 5 });

      expect(sent).toHaveLength(1);
      const url = new URL(sent[0].url);
      expect(`${url.origin}${url.pathname}`).toBe(target);
    },
  );

  it("throws the same shape for an unknown name", () => {
    expect(() => buildProvider(CATALOG, "bogus", CREDS)).toThrow(
      'Unknown search provider: "bogus"',
    );
  });

  it("tolerates absent credentials (the adapter reports the missing key later)", () => {
    for (const meta of BUILTIN_PROVIDERS) {
      expect(() => buildProvider(CATALOG, meta.name, {})).not.toThrow();
    }
  });
});

describe("capability — declared metadata and the adapter agree", () => {
  // Written out rather than derived: the providers with a native fetch endpoint
  // today, plus the built-in plain-HTTP one. A new provider must be added here
  // deliberately.
  const FETCH_CAPABLE = [
    "tavily",
    "serper",
    "exa",
    "youcom",
    "jina",
    "firecrawl",
    "fastcrw",
    "kagi",
    "parallel",
    "linkup",
    "ollama",
    "kimi",
    "zai",
    "http",
  ];

  // The providers whose endpoint is a grounded answer rather than result rows.
  const ANSWER_CAPABLE = ["grok", "gemini"];

  it("exposes fetch() exactly where the metadata declares it", () => {
    for (const meta of BUILTIN_PROVIDERS) {
      const provider = buildProvider(CATALOG, meta.name, { apiKey: "k" });
      const available = FETCH_CAPABLE.includes(meta.name);
      expect({
        name: meta.name,
        declared: meta.capabilities.fetch,
        actual: "fetch" in provider,
      }).toEqual({
        name: meta.name,
        declared: available,
        actual: available,
      });
    }
  });

  it("declares search exactly where the adapter implements it", () => {
    const declared = BUILTIN_PROVIDERS.filter((meta) => meta.capabilities.search).map(
      (meta) => meta.name,
    );
    // Every provider except the fetch-only one and the two answer-only ones.
    expect(declared).toEqual(
      EXPECTED_ORDER.filter((name) => name !== "http" && !ANSWER_CAPABLE.includes(name)),
    );
    for (const meta of BUILTIN_PROVIDERS) {
      const provider = buildProvider(CATALOG, meta.name, { apiKey: "k" });
      expect("search" in provider).toBe(meta.capabilities.search);
    }
  });

  it("exposes answer() exactly where the metadata declares it", () => {
    for (const meta of BUILTIN_PROVIDERS) {
      const provider = buildProvider(CATALOG, meta.name, { apiKey: "k" });
      const available = ANSWER_CAPABLE.includes(meta.name);
      expect({
        name: meta.name,
        declared: meta.capabilities.answer ?? false,
        actual: "answer" in provider,
      }).toEqual({
        name: meta.name,
        declared: available,
        actual: available,
      });
    }
  });
});
