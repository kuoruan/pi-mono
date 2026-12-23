import type {
  AnswerCallContext,
  AnswerCitation,
  AnswerResponse,
  ProviderDefinition,
} from "#src/catalog/types.ts";
import { asRows, providerApiKey, providerRequest } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";

const GROK_API_URL = "https://api.x.ai/v1/responses";
const GROK_API_KEY_ENV_VAR = "XAI_API_KEY";
const GROK_PROVIDER_NAME = "grok";
const GROK_PROVIDER_LABEL = "Grok";
// The model the vendor's own web-search guide passes; it has to be a model that
// accepts the `web_search` tool, and the answer is that model's output.
const GROK_ANSWER_MODEL = "grok-4.7";
const GROK_ANSWER_MODEL_ENV_VAR = "XAI_ANSWER_MODEL";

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
export const GROK_PROVIDER_META = {
  name: GROK_PROVIDER_NAME,
  label: GROK_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [GROK_API_KEY_ENV_VAR] } },
  headers: { api: true },
  options: {
    model: {
      env: [GROK_ANSWER_MODEL_ENV_VAR],
      default: GROK_ANSWER_MODEL,
    },
  },
  answer: {
    /**
     * @param query - The question to answer.
     * @param context - The call context: credentials, runtime, options and cancellation.
     * @returns The answer text and its citations.
     */
    async run(query: string, context: AnswerCallContext): Promise<AnswerResponse> {
      const apiKey = providerApiKey(context);
      const request = providerRequest(context);
      const model = context.options.model ?? GROK_ANSWER_MODEL;
      const res = await request(GROK_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          input: [{ role: "user", content: query }],
          tools: [{ type: "web_search" }],
        }),
        signal: context.signal,
      });

      const raw = await readApiJson<GrokResponse>(
        res,
        GROK_PROVIDER_LABEL,
        "Answer",
        context.signal,
      );
      return readGrokAnswer(raw);
    },
  },
} as const satisfies ProviderDefinition;
