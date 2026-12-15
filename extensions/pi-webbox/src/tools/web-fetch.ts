/**
 * `web_fetch` — the tool registration and its render.
 *
 * The URL is checked statically before the interceptor → provider chain runs;
 * the chain itself, truncation and spilling live in `fetchUrlContent`.
 */

import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { readConfig } from "#src/config/config.ts";
import { getVisibleProviderNames, instantiateProvider } from "#src/config/instantiate.ts";
import { type FetchDetails, fetchUrlContent } from "#src/fetch/content.ts";
import { parseAndAssertHttpUrl } from "#src/fetch/url-guard.ts";
import type { WebboxSession } from "#src/session.ts";

import { DEFAULT_WEB_FETCH_GUIDELINES, DEFAULT_WEB_FETCH_SNIPPET } from "./defaults.ts";
import { providerParameter } from "./provider-param.ts";
import { renderCallLine, renderErrorLine, renderPartialLine, withBackend } from "./render.ts";
import type { TextToolResult } from "./result.ts";

/**
 * Registers `web_fetch`, bound to the fetch provider the session holds. A
 * session with no fetch binding — a disabled or invalid slot — registers no
 * tool, the same rule `web_search` follows.
 *
 * @param pi - The host API to register into.
 * @param session - This load's session: the catalog, the fetcher, the binding.
 */
export function registerWebFetchTool(pi: ExtensionAPI, session: WebboxSession): void {
  if (!session.providers.fetch) return;

  const config = readConfig();
  const guidance = config.guidance?.fetch ?? {};
  const visibleProviders = getVisibleProviderNames(
    session.catalog,
    config,
    session.providers.fetch,
    "fetch",
  );

  pi.registerTool({
    name: "web_fetch",
    label: "Web Fetch",
    description:
      guidance.description ??
      "Fetch one URL. Returns readable text by default, Markdown with format 'markdown', or the raw body with format 'raw'. http and https only; long content is truncated.",
    promptSnippet: guidance.promptSnippet ?? DEFAULT_WEB_FETCH_SNIPPET,
    promptGuidelines: guidance.promptGuidelines ?? DEFAULT_WEB_FETCH_GUIDELINES,
    parameters: Type.Object({
      url: Type.String({
        description: "The URL to fetch. Must be http or https.",
      }),
      // A plain string enum for the same reason the `provider` parameter is one:
      // every provider accepts it.
      format: Type.Optional(
        Type.Unsafe<"text" | "markdown" | "raw">({
          type: "string",
          enum: ["text", "markdown", "raw"],
          description:
            "How to return the page: 'text' extracts readable text, 'markdown' converts HTML to Markdown, 'raw' returns the body as received. Default: 'text'.",
        }),
      ),
      ...providerParameter(visibleProviders, "web_fetch"),
    }),

    async execute(_toolCallId, params, signal, onUpdate, _ctx) {
      const { url, format = "text" } = params;
      // The parameter is absent when no other provider can fetch, so the static
      // parameter type cannot promise a string here.
      const override = typeof params.provider === "string" ? params.provider : undefined;
      parseAndAssertHttpUrl(url);

      onUpdate?.({
        content: [{ type: "text", text: `Fetching ${url}...` }],
        details: { url } as FetchDetails,
      });

      // The provider is resolved only once that chain needs it, so a missing
      // credential is reported by the provider that would use it rather than
      // pre-empting an interceptor that would have answered the URL.
      let backend: string | undefined;
      const { text, details } = await fetchUrlContent(url, {
        format,
        signal,
        provider: () => {
          const resolved = instantiateProvider(session.catalog, readConfig(), {
            tool: "fetch",
            bound: session.providers.fetch?.name,
            override,
            pageFetcher: session.pageFetcher,
          });
          backend = resolved.providerName;
          return resolved.provider;
        },
        interceptors: session.interceptors.interceptors,
      });
      const finalDetails = backend === undefined ? details : { ...details, backend };
      return {
        content: [{ type: "text", text }],
        details: finalDetails,
      } satisfies TextToolResult<FetchDetails>;
    },

    renderCall(args, theme) {
      return renderCallLine(
        theme,
        "WebFetch",
        args.url,
        [
          args.format && args.format !== "text" ? ` (${args.format})` : "",
          args.provider ? ` via ${args.provider}` : "",
        ].join(""),
      );
    },

    renderResult(result, { expanded, isPartial }, theme, context) {
      if (isPartial) return renderPartialLine(theme, "Fetching...");
      if (context.isError) return renderErrorLine(result, theme);
      const details = result.details as FetchDetails | undefined;
      // The provider that actually ran: the named per-call provider when the
      // call passed one, otherwise the bound provider; absent when an
      // interceptor answered.
      let text = withBackend(theme, theme.fg("success", "✓ Fetched"), details?.backend);
      if (details?.title) text += theme.fg("muted", `: ${details.title}`);
      if (details?.truncation?.truncated) text += theme.fg("warning", " (truncated)");
      if (expanded) text += renderFetchedContentPreview(details, theme);
      return new Text(text, 0, 0);
    },
  });
}

function renderFetchedContentPreview(details: FetchDetails | undefined, theme: Theme): string {
  const preview = details?.preview;
  if (!preview) return "";

  let text = "";
  for (const line of preview.lines) {
    text += `\n  ${theme.fg("dim", line)}`;
  }
  // Different omissions, and each says what happened: the response was cut
  // short (a file holds the rest), or only the preview is short (the model
  // already has everything, so pointing at a file would lie).
  if (details?.fullOutputPath) {
    text += `\n  ${theme.fg("warning", `Full content: ${details.fullOutputPath}`)}`;
  } else if (preview.omittedLines > 0) {
    text += `\n  ${theme.fg("muted", `... ${preview.omittedLines} more lines (preview only)`)}`;
  }
  return text;
}
