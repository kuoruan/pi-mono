/**
 * `web_answer` — a grounded answer from a provider that searches for you.
 *
 * Separate from `web_search` on purpose: the provider returns synthesized text
 * with citations, not result rows, and each call spends one model call at the
 * vendor. The tool is registered only when the `answer` slot names a provider,
 * so a configuration without one never starts paying for it.
 */

import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { createAnswerCallContext } from "#src/catalog/context.ts";
import type { AnswerCitation, AnswerResponse } from "#src/catalog/types.ts";
import { validateAnswerResponse } from "#src/catalog/validate.ts";
import type { ProviderCaller } from "#src/runtime/prepare.ts";
import { isRecord } from "#src/support/values.ts";

import { DEFAULT_WEB_ANSWER_GUIDELINES, DEFAULT_WEB_ANSWER_SNIPPET } from "./defaults.ts";
import { providerParameter } from "./provider-param.ts";
import {
  fitMetaParts,
  formatCount,
  renderCallLine,
  renderErrorLine,
  renderPartialLine,
  renderStatusLine,
  responsiveText,
  collapseToOneLine,
} from "./render.ts";

/** What a `web_answer` call reports to a renderer or a caller. */
export interface AnswerDetails {
  query: string;
  backend: string;
  citationCount: number;
  citations?: AnswerCitation[];
}

function isAnswerDetails(value: unknown): value is AnswerDetails {
  return isRecord(value) && typeof value.query === "string" && typeof value.backend === "string";
}

/**
 * The model-facing body: the answer, then the sources it cites. The closing line
 * is the trust marker: the text is provider-synthesized from web pages, so it
 * is input to check, not a verified fact.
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
 * Builds the `web_answer` definition bound to the provider the session holds
 * for the `answer` slot.
 *
 * @param caller - The load's live provider caller.
 * @returns The `web_answer` tool definition.
 */
export function createWebAnswerTool(caller: ProviderCaller) {
  const active = caller.bound("answer");
  if (!active) throw new Error("web_answer requires an answer provider binding.");
  const visibleProviders = caller.visibleProviders("answer", active);

  return defineTool({
    name: "web_answer",
    label: "Web Answer",
    description:
      "Ask a question and get an answer synthesized from live web results, with the sources it cites. " +
      "Each call spends one model call at the vendor. Use web_search when you need the sources themselves or want to compare pages.",
    promptSnippet: DEFAULT_WEB_ANSWER_SNIPPET,
    promptGuidelines: DEFAULT_WEB_ANSWER_GUIDELINES,
    parameters: Type.Object({
      query: Type.String({
        description: "The question to answer. Be specific and self-contained.",
        minLength: 1,
      }),
      ...providerParameter(visibleProviders, "web_answer"),
    }),

    async execute(_toolCallId, params, signal, onUpdate) {
      const query = params.query.trim();
      if (query === "") throw new Error("query must not be empty.");
      // The parameter is absent when no answer provider is usable, so the static
      // parameter type cannot promise a string here.
      const override = typeof params.provider === "string" ? params.provider : undefined;
      const prepared = caller.prepareAnswer({ override });
      const { providerName, definition, operation, creds, runtime, options } = prepared;

      onUpdate?.({
        content: [{ type: "text", text: `Asking ${definition.label}...` }],
        details: { query, backend: providerName, citationCount: 0 },
      });

      const response = validateAnswerResponse(
        providerName,
        await operation.run(
          query,
          createAnswerCallContext({ creds, runtime, optionsValues: options, signal }),
        ),
      );

      // A refusal or an empty answer is a result, not an error — and not a
      // verified result either: the report says the provider returned nothing.
      if (!response.answer.trim()) {
        return {
          content: [{ type: "text", text: `No answer returned for "${query}".` }],
          details: { query, backend: providerName, citationCount: 0 },
        };
      }

      return {
        content: [{ type: "text", text: formatAnswerBody(response, definition.label) }],
        details: {
          query,
          backend: providerName,
          citationCount: response.citations.length,
          citations: response.citations,
        },
      };
    },

    renderCall(args, theme) {
      const query = typeof args.query === "string" ? args.query : "";
      return renderCallLine(
        theme,
        "WebAnswer",
        `"${collapseToOneLine(query)}"`,
        args.provider ? ` via ${args.provider}` : "",
      );
    },

    renderResult(result, { isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Asking...");
      if (context.isError) return renderErrorLine(result, theme);
      const details = isAnswerDetails(result.details) ? result.details : undefined;
      const count = details?.citationCount ?? 0;
      return responsiveText((width) => {
        const base = renderStatusLine(theme, "success", "Answered");
        const parts = [
          ...(details?.backend ? [{ text: theme.fg("muted", details.backend), priority: 2 }] : []),
          { text: theme.fg("muted", formatCount(count, "source")), priority: 1 },
        ];
        return fitMetaParts(base, parts, width);
      });
    },
  });
}
