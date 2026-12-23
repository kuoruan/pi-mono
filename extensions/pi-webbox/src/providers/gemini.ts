import type {
  AnswerCallContext,
  AnswerCitation,
  AnswerResponse,
  ProviderDefinition,
} from "#src/catalog/types.ts";
import { asRows, providerApiKey, providerRequest } from "#src/providers/vendor.ts";
import { readApiJson } from "#src/support/http.ts";

const GEMINI_API_URL = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_API_KEY_ENV_VAR = "GEMINI_API_KEY";
const GEMINI_PROVIDER_NAME = "gemini";
const GEMINI_PROVIDER_LABEL = "Gemini";
// A model that accepts the `google_search` tool; the tool decides whether a
// search is needed and grounds the answer in its results.
const GEMINI_ANSWER_MODEL = "gemini-4-hydrogen";
const GEMINI_ANSWER_MODEL_ENV_VAR = "GEMINI_ANSWER_MODEL";

interface GeminiPart {
  text?: string;
}

interface GeminiChunk {
  web?: {
    uri?: string;
    title?: string;
  };
}

interface GeminiCandidate {
  content?: {
    parts?: GeminiPart[];
  };
  groundingMetadata?: {
    groundingChunks?: GeminiChunk[];
  };
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
}

/**
 * Collects the answer text and the pages it grounds on.
 *
 * @param response - The `generateContent` body.
 * @returns The concatenated answer and one citation per distinct URI.
 */
function readGeminiAnswer(response: GeminiResponse | null): AnswerResponse {
  let answer = "";
  const citations: AnswerCitation[] = [];
  const seen = new Set<string>();
  for (const candidate of asRows(response?.candidates)) {
    for (const part of asRows(candidate?.content?.parts)) {
      // The fields come from the vendor's JSON, so each is checked rather than
      // trusted: what the tool cannot render is dropped, never coerced.
      if (typeof part?.text === "string") answer += part.text;
    }
    for (const chunk of asRows(candidate?.groundingMetadata?.groundingChunks)) {
      const web = chunk?.web;
      if (!web) continue;
      const uri = web.uri;
      if (typeof uri !== "string" || uri === "" || seen.has(uri)) continue;
      seen.add(uri);
      const title = web.title;
      citations.push(typeof title === "string" && title ? { url: uri, title } : { url: uri });
    }
  }
  return { answer, citations };
}

/**
 * Gemini with Grounding with Google Search. The grounded source URIs are kept
 * exactly as the API returns them: Google's terms forbid shortening or
 * resolving the redirect URLs it hands out.
 */
export const GEMINI_PROVIDER_META = {
  name: GEMINI_PROVIDER_NAME,
  label: GEMINI_PROVIDER_LABEL,
  connection: { apiKey: { required: true, env: [GEMINI_API_KEY_ENV_VAR] } },
  headers: { api: true },
  options: {
    model: {
      env: [GEMINI_ANSWER_MODEL_ENV_VAR],
      default: GEMINI_ANSWER_MODEL,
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
      const model = context.options.model ?? GEMINI_ANSWER_MODEL;
      const res = await request(`${GEMINI_API_URL}/models/${model}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // The key travels in a header, not the query string, so it cannot
          // land in a proxy's access log.
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: query }] }],
          tools: [{ google_search: {} }],
        }),
        signal: context.signal,
      });

      const raw = await readApiJson<GeminiResponse>(
        res,
        GEMINI_PROVIDER_LABEL,
        "Answer",
        context.signal,
      );
      return readGeminiAnswer(raw);
    },
  },
} as const satisfies ProviderDefinition;
