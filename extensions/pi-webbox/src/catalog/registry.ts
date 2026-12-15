/**
 * The provider catalog: one list that is both the metadata table and the
 * construction table, because each {@link ProviderMeta} carries its own
 * `create`. Order is user-visible — the picker, `/webbox providers`, and every
 * tool's provider enum follow it.
 *
 * The catalog is a value, not a module-level singleton: the extension load
 * builds one and hands it to the tools, the picker and `/webbox status`. Nothing here
 * mutates, so loads in one process cannot read each other's providers.
 */

import type { ProviderTool } from "#src/catalog/types.ts";
import { BAIDU_PROVIDER_META } from "#src/providers/baidu.ts";
import { BRAVE_PROVIDER_META } from "#src/providers/brave.ts";
import { DEEPSEEK_PROVIDER_META } from "#src/providers/deepseek.ts";
import { DOUBAO_PROVIDER_META } from "#src/providers/doubao.ts";
import { DUCKDUCKGO_PROVIDER_META } from "#src/providers/duckduckgo.ts";
import { EXA_PROVIDER_META } from "#src/providers/exa.ts";
import { FASTCRW_PROVIDER_META } from "#src/providers/fastcrw.ts";
import { FIRECRAWL_PROVIDER_META } from "#src/providers/firecrawl.ts";
import { GEMINI_PROVIDER_META } from "#src/providers/gemini.ts";
import { GROK_PROVIDER_META } from "#src/providers/grok.ts";
import { HTTP_FETCH_PROVIDER_META } from "#src/providers/http.ts";
import { JINA_PROVIDER_META } from "#src/providers/jina.ts";
import { KAGI_PROVIDER_META } from "#src/providers/kagi.ts";
import { KIMI_PROVIDER_META } from "#src/providers/kimi.ts";
import { LINKUP_PROVIDER_META } from "#src/providers/linkup.ts";
import { MINIMAX_PROVIDER_META } from "#src/providers/minimax.ts";
import { OLLAMA_PROVIDER_META } from "#src/providers/ollama.ts";
import { PARALLEL_PROVIDER_META } from "#src/providers/parallel.ts";
import { PERPLEXITY_PROVIDER_META } from "#src/providers/perplexity.ts";
import { SEARXNG_PROVIDER_META } from "#src/providers/searxng.ts";
import { SERPER_PROVIDER_META } from "#src/providers/serper.ts";
import { TAVILY_PROVIDER_META } from "#src/providers/tavily.ts";
import { YOUCOM_PROVIDER_META } from "#src/providers/youcom.ts";
import { ZAI_PROVIDER_META } from "#src/providers/zai.ts";

import type {
  ProviderAdapter,
  ProviderCatalog,
  ProviderCredentials,
  ProviderMeta,
  ProviderRuntime,
} from "./types.ts";

// Typed as `readonly ProviderMeta[]`, not `as const`: iterators read the
// optional META fields without per-element narrowing.
export const BUILTIN_PROVIDERS: readonly ProviderMeta[] = [
  BRAVE_PROVIDER_META,
  DUCKDUCKGO_PROVIDER_META,
  TAVILY_PROVIDER_META,
  SERPER_PROVIDER_META,
  EXA_PROVIDER_META,
  YOUCOM_PROVIDER_META,
  JINA_PROVIDER_META,
  FIRECRAWL_PROVIDER_META,
  FASTCRW_PROVIDER_META,
  PERPLEXITY_PROVIDER_META,
  KAGI_PROVIDER_META,
  PARALLEL_PROVIDER_META,
  LINKUP_PROVIDER_META,
  SEARXNG_PROVIDER_META,
  OLLAMA_PROVIDER_META,
  DEEPSEEK_PROVIDER_META,
  KIMI_PROVIDER_META,
  ZAI_PROVIDER_META,
  BAIDU_PROVIDER_META,
  DOUBAO_PROVIDER_META,
  MINIMAX_PROVIDER_META,
  GROK_PROVIDER_META,
  GEMINI_PROVIDER_META,
  HTTP_FETCH_PROVIDER_META,
];

/**
 * The metadata registered for `name`.
 *
 * @param catalog - The catalog to search.
 * @param name - The provider name.
 * @returns Its metadata, or `undefined` when no provider claims the name.
 */
export function findProvider(catalog: ProviderCatalog, name: string): ProviderMeta | undefined {
  return catalog.metas.find((candidate) => candidate.name === name);
}

/**
 * The names a per-call provider may take for one capability, so the error never
 * offers a name that slot could not use.
 *
 * @param catalog - The providers this session loaded.
 * @param tool - The capability the per-call provider has to serve.
 * @returns The names that declare it, in registration order.
 */
export function providerNamesFor(catalog: ProviderCatalog, tool: ProviderTool): readonly string[] {
  return catalog.metas.filter((meta) => meta.capabilities[tool]).map((meta) => meta.name);
}

/**
 * Builds the adapter registered for `name` — whichever capability it declares.
 *
 * @param catalog - The catalog to read.
 * @param name - The provider name; must be one of its entries.
 * @param creds - The API key and base URL resolved for that provider.
 * @param runtime - The page fetcher and the proxy `api` setting this load lends.
 * @returns The adapter, typed by the capability its metadata declares.
 * @throws Error when no provider is registered under `name`.
 */
export function buildProvider(
  catalog: ProviderCatalog,
  name: string,
  creds: ProviderCredentials,
  runtime?: ProviderRuntime,
): ProviderAdapter {
  const meta = findProvider(catalog, name);
  if (!meta) throw new Error(`Unknown provider: "${name}"`);
  return meta.create(creds, runtime);
}
