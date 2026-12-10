import type {
  AnswerCitation,
  AnswerContext,
  AnswerProvider,
  AnswerResponse,
  ProviderCredentials,
  ProviderMeta,
  ProviderRuntime,
} from "#src/catalog/types.ts";
import { asRows, VendorBackedProvider } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";

const GROK_API_URL = "https://api.x.ai/v1/responses";
const GROK_API_KEY_ENV_VAR = "XAI_API_KEY";
// The model the vendor's own web-search guide passes; it has to be a model that
// accepts the `web_search` tool, and the answer is that model's output.
const GROK_MODEL = "grok-4.7";

export const GROK_PROVIDER_META: ProviderMeta = {
  name: "grok",
  label: "Grok",
  capabilities: { search: false, fetch: false, answer: true },
  connection: { apiKey: { required: true, env: [GROK_API_KEY_ENV_VAR] } },
  create: (creds: ProviderCredentials, runtime?: ProviderRuntime) =>
    new GrokProvider({
      apiKey: creds.apiKey,
      headers: creds.headers?.api,
      proxy: runtime?.proxy,
    }),
};

interface GrokAnnotation {
  type?: string;
  url?: string;
  title?: string;
}

interface GrokContentBlock {
  type?: string;
  text?: string;
  annotations?: GrokAnnotation[];
}

interface GrokOutputItem {
  type?: string;
  content?: GrokContentBlock[];
}

interface GrokResponse {
  output?: GrokOutputItem[];
}

/**
 * Collects the answer text and the sources its citations name.
 *
 * @param response - The Responses API body.
 * @returns The concatenated answer and one citation per distinct URL.
 */
function readGrokAnswer(response: GrokResponse | null): AnswerResponse {
  let answer = "";
  const citations: AnswerCitation[] = [];
  const seen = new Set<string>();
  for (const item of asRows(response?.output)) {
    for (const block of asRows(item?.content)) {
      if (block?.type !== "output_text") continue;
      // The fields come from the vendor's JSON, so each is checked rather than
      // trusted: what the tool cannot render is dropped, never coerced.
      if (typeof block.text === "string") answer += block.text;
      for (const annotation of asRows(block.annotations)) {
        if (annotation?.type !== "url_citation") continue;
        const url = annotation.url;
        if (typeof url !== "string" || url === "" || seen.has(url)) continue;
        seen.add(url);
        // xAI's `title` is the citation's label — the number matching the
        // `[[N]](url)` link in the answer text — not the page's title.
        const title = annotation.title;
        citations.push(typeof title === "string" && title ? { url, title } : { url });
      }
    }
  }
  return { answer, citations };
}

/**
 * Grok with xAI's `web_search` tool: the model searches, then answers with
 * inline citations. This is an answer provider, not a search one — the output
 * is the synthesized text, and the citations sit on `output[].content[].annotations`.
 */
export class GrokProvider extends VendorBackedProvider implements AnswerProvider {
  readonly name = GROK_PROVIDER_META.name;
  readonly label = GROK_PROVIDER_META.label;

  /**
   * @param query - The question to answer.
   * @param context - The call's cancellation signal.
   * @returns The answer text and its citations.
   */
  async answer(query: string, context: AnswerContext): Promise<AnswerResponse> {
    const res = await this.request(GROK_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: GROK_MODEL,
        input: [{ role: "user", content: query }],
        tools: [{ type: "web_search" }],
      }),
      signal: context.signal,
    });

    const raw = await readApiJson<GrokResponse>(res, this.label, "Answer");
    return readGrokAnswer(raw);
  }
}
