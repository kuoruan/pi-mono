/**
 * `web_answer` — a grounded answer from a provider that searches for you.
 *
 * Separate from `web_search` on purpose: the provider returns synthesized text
 * with citations, not result rows, and a call spends a model call at the vendor.
 * The tool is registered only when the `answer` slot names a provider, so a
 * config written before this existed never starts paying for one.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import type { AnswerCitation, AnswerResponse } from "#src/catalog/types.ts";
import { readConfig } from "#src/config/config.ts";
import { instantiateProvider } from "#src/config/instantiate.ts";
import type { WebboxSession } from "#src/session.ts";

import { DEFAULT_WEB_ANSWER_GUIDELINES, DEFAULT_WEB_ANSWER_SNIPPET } from "./defaults.ts";
import type { TextToolResult } from "./result.ts";

/** What a `web_answer` call reports to a renderer or a caller. */
export interface AnswerDetails {
  query: string;
  backend: string;
  citationCount: number;
  citations?: AnswerCitation[];
}

/**
 * The model-facing body: the answer, then the sources it cites. The closing line
 * is the trust marker — the text is vendor synthesis over web pages, so it is
 * input to check, not a verified fact.
 *
 * @param response - What the provider returned.
 * @param label - The provider's display name, for the closing line.
 * @returns The text the model reads.
 */
function formatAnswerBody(response: AnswerResponse, label: string): string {
  const lines = [response.answer.trim()];
  if (response.citations.length > 0) {
    lines.push("", "**Sources:**");
    for (const citation of response.citations) {
      const title = citation.title?.trim() || citation.url;
      lines.push(`- [${title}](${citation.url})`);
    }
  } else {
    lines.push("", "(no sources cited)");
  }
  lines.push(
    "",
    `(Answer synthesized by ${label} from live web results; verify key facts against the sources.)`,
  );
  return lines.join("\n");
}

/**
 * Registers `web_answer`, bound to the provider the session holds for the
 * `answer` slot. No binding registers no tool.
 *
 * @param pi - The host API to register into.
 * @param session - This load's session: the catalog and the binding.
 */
export function registerWebAnswerTool(pi: ExtensionAPI, session: WebboxSession): void {
  const active = session.providers.answer;
  if (!active) return;

  pi.registerTool({
    name: "web_answer",
    label: "Web Answer",
    description:
      "Ask a question and get an answer grounded in live web results, with the sources it cites. " +
      "Costs a model call at the provider. Prefer web_search when you need to read the sources yourself.",
    promptSnippet: DEFAULT_WEB_ANSWER_SNIPPET,
    promptGuidelines: DEFAULT_WEB_ANSWER_GUIDELINES,
    parameters: Type.Object({
      query: Type.String({
        description: "The question to answer. Be specific and self-contained.",
      }),
    }),

    async execute(_toolCallId, params, signal, onUpdate) {
      const callConfig = readConfig();
      const { providerName, provider } = instantiateProvider(session.catalog, callConfig, {
        tool: "answer",
        bound: session.providers.answer?.name,
      });

      onUpdate?.({
        content: [{ type: "text", text: `Asking ${provider.label}...` }],
        details: { query: params.query, backend: providerName, citationCount: 0 },
      });

      const response = await provider.answer(params.query, { signal });

      // A refusal or an empty answer is a result, not an error — and not a
      // verified one either: the report says the provider returned nothing.
      if (!response.answer.trim()) {
        const empty: TextToolResult<AnswerDetails> = {
          content: [{ type: "text", text: `No answer returned for "${params.query}".` }],
          details: { query: params.query, backend: providerName, citationCount: 0 },
        };
        return empty;
      }

      return {
        content: [{ type: "text", text: formatAnswerBody(response, provider.label) }],
        details: {
          query: params.query,
          backend: providerName,
          citationCount: response.citations.length,
          citations: response.citations,
        },
      };
    },

    renderCall(args, theme, _context) {
      let text = theme.fg("toolTitle", theme.bold("WebAnswer "));
      text += theme.fg("accent", `"${args.query}"`);
      return new Text(text, 0, 0);
    },

    renderResult(result, { isPartial }, theme, _context) {
      if (isPartial) {
        return new Text(theme.fg("warning", "Asking..."), 0, 0);
      }
      const details = result.details as AnswerDetails | undefined;
      const count = details?.citationCount ?? 0;
      let text = theme.fg("success", "✓ answer");
      if (details?.backend) text += theme.fg("muted", ` · ${details.backend}`);
      text += theme.fg("muted", ` · ${count} source${count !== 1 ? "s" : ""}`);
      return new Text(text, 0, 0);
    },
  });
}
