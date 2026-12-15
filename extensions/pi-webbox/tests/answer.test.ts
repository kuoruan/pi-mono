/**
 * `web_answer` and the answer adapters it drives: Grok's `web_search` tool
 * and Gemini's Grounding with Google Search.
 *
 * Every contract here comes from the vendor's own API reference; no request
 * leaves for a real endpoint, and nothing asserts what an account would see.
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { providerModulesDir } from "#src/catalog/module-loader.ts";
import { getConfigPath, readConfig } from "#src/config/config.ts";
import type { AnswerDetails } from "#src/tools/web-answer.ts";

import { writeConfig } from "./support/config.ts";
import { useProviderServer } from "./support/msw.ts";
import { runWebboxCommand, answerSelects, createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";

const CONFIG_PATH = getConfigPath();
const { stubJson } = useProviderServer();

type Captured = Awaited<ReturnType<typeof registerAndCapture>>["captured"];

/**
 * Runs `web_answer` once and returns the tool result.
 *
 * @param captured - The registered tool set.
 * @param query - The question to ask.
 * @param signal - Cancellation to pass through, for the abort test.
 * @param params - Further parameters, such as a per-call `provider`.
 * @returns The tool result, or undefined when the tool is not registered.
 */
async function ask(
  captured: Captured,
  query = "Who won Euro 2024?",
  signal?: AbortSignal,
  params: Record<string, unknown> = {},
) {
  return captured.tools
    .get("web_answer")
    ?.execute?.("tc", { query, ...params }, signal, undefined, createMockCtx());
}

const GROK_URL = "https://api.x.ai/v1/responses";
const GEMINI_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent";

const GROK_BODY = {
  output: [
    {
      type: "message",
      content: [
        {
          type: "output_text",
          text: "Spain won Euro 2024.",
          annotations: [
            {
              type: "url_citation",
              url: "https://www.uefa.com/euro2024",
              title: "uefa.com",
              start_index: 0,
              end_index: 5,
            },
            {
              type: "url_citation",
              url: "https://www.uefa.com/euro2024",
              title: "uefa.com",
              start_index: 6,
              end_index: 21,
            },
          ],
        },
      ],
    },
  ],
};

const GEMINI_BODY = {
  candidates: [
    {
      content: { parts: [{ text: "Spain won Euro 2024." }] },
      groundingMetadata: {
        groundingChunks: [
          {
            web: {
              uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/A",
              title: "uefa.com",
            },
          },
          {
            web: {
              uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/A",
              title: "uefa.com",
            },
          },
        ],
      },
    },
  ],
};

beforeEach(() => {
  rmSync(CONFIG_PATH, { force: true });
  delete process.env.GEMINI_API_KEY;
  delete process.env.XAI_API_KEY;
  delete process.env.GEMINI_ANSWER_MODEL;
  delete process.env.XAI_ANSWER_MODEL;
});

describe("web_answer registration", () => {
  it("registers no tool when no answer provider is configured", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http" } });
    const { captured } = await registerAndCapture();
    expect(captured.tools.get("web_answer")).toBeUndefined();
    expect(captured.tools.get("web_search")).toBeDefined();
  });

  it("does not enable answers from the shared provider string", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: "grok" });
    const { captured } = await registerAndCapture();
    expect(captured.tools.get("web_answer")).toBeUndefined();
    // The shared name cannot search either, so the search slot reports it.
    expect(captured.tools.get("web_search")).toBeUndefined();
  });

  it("registers the tool when the answer slot names a provider", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    const sent = stubJson((u) => u === GROK_URL, GROK_BODY);
    const { captured } = await registerAndCapture();

    const r = await ask(captured);
    const details = r?.details as AnswerDetails;

    expect(sent[0].headers.get("Authorization")).toBe("Bearer xai-key");
    expect(JSON.parse(sent[0].body)).toEqual({
      model: "grok-4.7",
      input: [{ role: "user", content: "Who won Euro 2024?" }],
      tools: [{ type: "web_search" }],
    });
    expect(details).toEqual({
      query: "Who won Euro 2024?",
      backend: "grok",
      citationCount: 1,
      citations: [{ url: "https://www.uefa.com/euro2024", title: "uefa.com" }],
    });
    expect(r?.content[0]).toMatchObject({
      text: expect.stringContaining("**Sources:**"),
    });
  });
});

describe("web_answer provider parameter", () => {
  it("answers with the provider the call names instead of the configured one", async () => {
    process.env.XAI_API_KEY = "xai-key";
    process.env.GEMINI_API_KEY = "gem-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    const grok = stubJson((u) => u === GROK_URL, GROK_BODY);
    const gemini = stubJson((u) => u === GEMINI_URL, GEMINI_BODY);
    const { captured } = await registerAndCapture();

    const r = await ask(captured, undefined, undefined, { provider: "gemini" });

    expect(gemini).toHaveLength(1);
    expect(grok).toHaveLength(0);
    const details = r?.details as AnswerDetails | undefined;
    expect(details?.backend).toBe("gemini");
  });

  it("omits the parameter when the configured provider is the only one that can answer", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    const { captured } = await registerAndCapture();
    const schema = captured.tools.get("web_answer")?.parameters as unknown as {
      properties: Record<string, unknown>;
    };
    // `gemini` has no key, so naming it could only fail: the parameter would
    // advertise a choice the call does not have.
    expect(Object.keys(schema.properties)).toEqual(["query"]);
  });

  it("offers both answer providers in the schema when both can answer", async () => {
    process.env.XAI_API_KEY = "xai-key";
    process.env.GEMINI_API_KEY = "gem-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    const { captured } = await registerAndCapture();
    const schema = captured.tools.get("web_answer")?.parameters as unknown as {
      properties: { provider: { enum: string[] } };
    };
    expect(schema.properties.provider.enum).toEqual(["grok", "gemini"]);
  });

  it("rejects a name that cannot answer", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    stubJson(() => true, GROK_BODY);
    const { captured } = await registerAndCapture();

    await expect(ask(captured, undefined, undefined, { provider: "brave" })).rejects.toThrow(
      'Unknown web_answer provider: "brave".',
    );
  });
});

describe("web_answer output", () => {
  it("sends the question with the google_search tool and keeps redirect URIs verbatim", async () => {
    process.env.GEMINI_API_KEY = "gem-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "gemini" } });
    const sent = stubJson((u) => u === GEMINI_URL, GEMINI_BODY);
    const { captured } = await registerAndCapture();

    const r = await ask(captured);
    const details = r?.details as AnswerDetails;

    expect(sent[0].headers.get("x-goog-api-key")).toBe("gem-key");
    expect(sent[0].headers.get("Authorization")).toBeNull();
    expect(JSON.parse(sent[0].body)).toEqual({
      contents: [{ role: "user", parts: [{ text: "Who won Euro 2024?" }] }],
      tools: [{ google_search: {} }],
    });
    expect(details.citations).toEqual([
      {
        url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/A",
        title: "uefa.com",
      },
    ]);
  });

  it("uses the configured grok model option", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({
      provider: { search: "brave", fetch: "http", answer: "grok" },
      options: { grok: { model: "grok-config-model" } },
    });
    const sent = stubJson((u) => u === GROK_URL, GROK_BODY);
    const { captured } = await registerAndCapture();

    await ask(captured);

    expect(JSON.parse(sent[0].body).model).toBe("grok-config-model");
  });

  it("lets XAI_ANSWER_MODEL win over the configured grok model", async () => {
    process.env.XAI_API_KEY = "xai-key";
    process.env.XAI_ANSWER_MODEL = "grok-env-model";
    writeConfig({
      provider: { search: "brave", fetch: "http", answer: "grok" },
      options: { grok: { model: "grok-config-model" } },
    });
    const sent = stubJson((u) => u === GROK_URL, GROK_BODY);
    const { captured } = await registerAndCapture();

    await ask(captured);

    expect(JSON.parse(sent[0].body).model).toBe("grok-env-model");
  });

  it("uses GEMINI_ANSWER_MODEL in the generateContent endpoint", async () => {
    process.env.GEMINI_API_KEY = "gem-key";
    process.env.GEMINI_ANSWER_MODEL = "gemini-env-model";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "gemini" } });
    const url =
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-env-model:generateContent";
    const sent = stubJson((u) => u === url, GEMINI_BODY);
    const { captured } = await registerAndCapture();

    const r = await ask(captured);

    expect(sent).toHaveLength(1);
    expect(r?.details).toMatchObject({ backend: "gemini" });
  });

  it("states in the body that the answer is vendor synthesis to verify", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    stubJson(() => true, GROK_BODY);
    const { captured } = await registerAndCapture();

    const r = await ask(captured);
    expect(r!.content[0]).toMatchObject({
      text: expect.stringContaining(
        "(Answer synthesized by Grok from live web results; verify key facts against the sources.)",
      ),
    });
  });

  it("drops a citation whose vendor fields are not strings, keeping the rest", async () => {
    // The vendor's JSON is a trust boundary: a shape the tool cannot render is
    // dropped, never coerced into "5" or "[object Object]".
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    stubJson(() => true, {
      output: [
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "Answer.",
              annotations: [
                { type: "url_citation", url: 42, title: "nope" },
                { type: "url_citation", url: "https://ok.example", title: 7 },
                { type: "url_citation", url: "https://labelled.example", title: "2" },
              ],
            },
          ],
        },
      ],
    });
    const { captured } = await registerAndCapture();

    const r = await ask(captured);
    const details = r!.details as AnswerDetails;
    expect(details.citations).toEqual([
      { url: "https://ok.example" },
      // xAI labels sources by number; the label is what the Sources list shows.
      { url: "https://labelled.example", title: "2" },
    ]);
    expect(r!.content[0]).toMatchObject({
      text: expect.stringContaining("- [https://ok.example](https://ok.example)"),
    });
    expect(r!.content[0]).toMatchObject({
      text: expect.stringContaining("- [2](https://labelled.example)"),
    });
  });

  it("drops a Gemini chunk without a usable web source", async () => {
    process.env.GEMINI_API_KEY = "gem-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "gemini" } });
    stubJson(() => true, {
      candidates: [
        {
          content: { parts: [{ text: "Spain won." }] },
          groundingMetadata: {
            groundingChunks: [
              {},
              { web: {} },
              { web: { uri: 42 } },
              { web: { uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/B" } },
            ],
          },
        },
      ],
    });
    const { captured } = await registerAndCapture();

    const r = await ask(captured);
    expect((r!.details as AnswerDetails).citations).toEqual([
      { url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/B" },
    ]);
  });

  it("reports an unreadable Grok body as an empty answer instead of throwing", async () => {
    // A 200 whose body is not the documented shape is still the vendor's answer:
    // no text means "nothing came back", not a TypeError from inside the reader.
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    stubJson(() => true, null);
    const { captured } = await registerAndCapture();

    const r = await ask(captured, "shapeless");
    expect(r!.content[0]).toEqual({
      type: "text",
      text: 'No answer returned for "shapeless".',
    });

    stubJson(() => true, {
      output: [null, { content: [null, { type: "output_text", text: 5 }] }],
    });
    const second = await ask((await registerAndCapture()).captured, "shapeless");
    expect(second!.content[0]).toMatchObject({ text: expect.stringContaining("No answer") });
  });

  it("reports an unreadable Gemini body as an empty answer instead of throwing", async () => {
    process.env.GEMINI_API_KEY = "gem-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "gemini" } });
    stubJson(() => true, { candidates: [null, { content: { parts: [null] } }] });
    const { captured } = await registerAndCapture();

    const r = await ask(captured, "shapeless");
    expect(r!.content[0]).toEqual({
      type: "text",
      text: 'No answer returned for "shapeless".',
    });
  });

  it("says so when the provider cites nothing, without claiming a sourced answer", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    stubJson(() => true, {
      output: [{ type: "message", content: [{ type: "output_text", text: "42." }] }],
    });
    const { captured } = await registerAndCapture();

    const r = await ask(captured);
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("(no sources cited)") });
    expect((r!.details as AnswerDetails).citationCount).toBe(0);
  });

  it("rejects a blank question before calling the provider", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    const { captured } = await registerAndCapture();

    await expect(ask(captured, "   ")).rejects.toThrow("query must not be empty.");
  });

  it("reports an empty answer as a result, not an error", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    stubJson(() => true, { output: [] });
    const { captured } = await registerAndCapture();

    const r = await ask(captured, "unanswerable");
    expect(r!.content[0]).toEqual({
      type: "text",
      text: 'No answer returned for "unanswerable".',
    });
    expect((r!.details as AnswerDetails).citationCount).toBe(0);
  });

  it("wraps non-2xx as 'Grok Answer API error (status)'", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    stubJson(() => true, { error: "boom" }, 500);
    const { captured } = await registerAndCapture();
    await expect(ask(captured)).rejects.toThrow("Grok Answer API error (500)");
  });

  it("propagates the caller's cancellation", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    stubJson(() => true, GROK_BODY);
    const { captured } = await registerAndCapture();
    const controller = new AbortController();
    controller.abort();
    await expect(ask(captured, "anything", controller.signal)).rejects.toThrow(/aborted/i);
  });

  it("refuses the call before the adapter when the key is missing", async () => {
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "gemini" } });
    const { captured } = await registerAndCapture();
    await expect(ask(captured)).rejects.toThrow(
      'Provider "gemini" needs an API key (set GEMINI_API_KEY). Run /webbox config to configure it.',
    );
  });
});

describe("/webbox with answers", () => {
  it("reports the answer slot in the status report", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({ provider: { search: "brave", fetch: "http", answer: "grok" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx();
    await runWebboxCommand(captured, "status", ctx);
    const report = ctx.ui.notify.mock.calls[0]?.[0] ?? "";
    expect(report).toContain("  answer provider: grok (source: config)");
    expect(report).toContain("  search provider: brave (source: config)");
    expect(report).toContain("model grok-4.7 (source: default)");
  });

  it("reports answer model options with their source", async () => {
    process.env.XAI_API_KEY = "xai-key";
    writeConfig({
      provider: { search: "brave", fetch: "http", answer: "grok" },
      options: { grok: { model: "grok-config-model" } },
    });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx();
    await runWebboxCommand(captured, "status", ctx);
    const report = ctx.ui.notify.mock.calls[0]?.[0] ?? "";
    expect(report).toContain("model grok-config-model (source: config)");

    process.env.XAI_ANSWER_MODEL = "grok-env-model";
    const { captured: envCaptured } = await registerAndCapture();
    const envCtx = createMockCtx();
    await runWebboxCommand(envCaptured, "status", envCtx);
    const envReport = envCtx.ui.notify.mock.calls[0]?.[0] ?? "";
    expect(envReport).toContain("model grok-env-model (source: env)");
  });

  it("shows the answer slot as disabled when nothing names it", async () => {
    writeConfig({ provider: { search: "brave", fetch: "http" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx();
    await runWebboxCommand(captured, "status", ctx);
    const report = ctx.ui.notify.mock.calls[0]?.[0] ?? "";
    // Nothing named it, and no `null` was written: the line says which.
    expect(report).toContain("  answer provider: disabled (no default)");
  });

  it("still names an explicit null as the reason", async () => {
    writeConfig({ provider: { search: "brave", fetch: "http", answer: null } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx();
    await runWebboxCommand(captured, "status", ctx);
    const report = ctx.ui.notify.mock.calls[0]?.[0] ?? "";
    expect(report).toContain("  answer provider: disabled (set to null)");
  });

  it("enables answers through /webbox config and saves the slot", async () => {
    process.env.XAI_API_KEY = "xai-key";
    // Key-free providers for the search and fetch slots, so the only thing the save can add
    // is the answer slot itself.
    writeConfig({ provider: { search: "searxng", fetch: "http" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "SearXNG", "Built-in HTTP", "Grok");
    // SearXNG's URL keeps its declared default, so the flow asks for no key.
    ctx.ui.input.mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);

    const saved = readConfig();
    expect(saved.provider).toEqual({
      search: "searxng",
      fetch: "http",
      answer: "grok",
    });
    // The answer provider's key comes from the environment: nothing to store.
    expect(saved.apiKeys).toBeUndefined();
  });
});

describe("a custom provider that answers", () => {
  const MODULES = providerModulesDir();

  /**
   * Writes the module every case in this block loads.
   *
   * @param body - The module's source, given the object it default-exports.
   */
  function writeModule(body: string): void {
    mkdirSync(MODULES, { recursive: true });
    writeFileSync(join(MODULES, "mine.ts"), body, "utf-8");
  }

  afterEach(() => {
    rmSync(MODULES, { recursive: true, force: true });
    delete process.env.ANSWERING_URL;
  });

  it("answers through the module and reports it as the backend", async () => {
    writeModule(`export default {
  name: "mine",
  label: "Mine",
  answer: { run: async (query) => ({ answer: "A: " + query, citations: [{ url: "https://a.test", title: "A" }] }) },
};
`);
    writeConfig({ provider: { search: "searxng", fetch: "http", answer: "mine" } });
    const { captured } = await registerAndCapture();

    const r = await ask(captured, "why");
    expect((r!.details as AnswerDetails).backend).toBe("mine");
    expect(r!.content[0]).toMatchObject({
      text: expect.stringContaining("A: why"),
    });
    expect(r!.content[0]).toMatchObject({
      text: expect.stringContaining("[A](https://a.test)"),
    });
  });

  it("is configured like any other capability: key and its own base URL", async () => {
    writeModule(`export default {
  name: "mine",
  label: "Mine",
  connection: {
    apiKey: { required: true, env: ["ANSWERING_KEY"] },
    baseUrl: { answer: { required: true, env: ["ANSWERING_URL"], default: "http://default.test" } },
  },
  answer: { run: async (query, context) => ({ answer: JSON.stringify(context.creds), citations: [] }) },
};
`);
    writeConfig({
      provider: { search: "searxng", fetch: "http", answer: "mine" },
      apiKeys: { mine: "from-config" },
      baseUrls: { mine: { answer: "http://configured.test" } },
    });
    const { captured } = await registerAndCapture();

    const r = await ask(captured, "q");
    expect(JSON.parse((r!.content[0] as { text: string }).text.split("\n")[0])).toEqual({
      apiKey: "from-config",
      baseUrl: "http://configured.test",
    });

    // The environment wins over the file, the same order search and fetch use.
    process.env.ANSWERING_URL = "http://from-env.test";
    const { captured: reloaded } = await registerAndCapture();
    const env = await ask(reloaded, "q");
    expect(JSON.parse((env!.content[0] as { text: string }).text.split("\n")[0])).toEqual({
      apiKey: "from-config",
      baseUrl: "http://from-env.test",
    });
  });

  it("asks for the answer URL in /webbox config and stores it under that capability", async () => {
    writeModule(`export default {
  name: "mine",
  label: "Mine",
  connection: { baseUrl: { answer: { required: true, env: [] } } },
  answer: { run: async (query) => ({ answer: query, citations: [] }) },
};
`);
    writeConfig({ provider: { search: "searxng", fetch: "http" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "SearXNG", "Built-in HTTP", "Mine");
    // SearXNG keeps its default URL; the module's answer URL is then asked for.
    ctx.ui.input.mockResolvedValueOnce("").mockResolvedValueOnce("http://answer.test");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().provider).toEqual({
      search: "searxng",
      fetch: "http",
      answer: "mine",
    });
    expect(readConfig().baseUrls).toEqual({ mine: { answer: "http://answer.test" } });
    expect(ctx.ui.input.mock.calls[1]?.[0]).toBe(
      "Mine answer base URL — Leave blank to keep this field unset.",
    );
  });

  it("reports its answer base URL in /webbox status", async () => {
    writeModule(`export default {
  name: "mine",
  label: "Mine",
  connection: { baseUrl: { answer: { required: true, env: [] } } },
  answer: { run: async (query) => ({ answer: query, citations: [] }) },
};
`);
    writeConfig({
      provider: { search: "searxng", fetch: "http", answer: "mine" },
      baseUrls: { mine: { answer: "http://answer.test" } },
    });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx();
    await runWebboxCommand(captured, "status", ctx);
    const report = ctx.ui.notify.mock.calls[0]?.[0] ?? "";
    expect(report).toContain("  answer provider: mine (source: config)");
    expect(report).toContain("mine: answer base URL set (source: config)");
  });

  it("refuses the call, naming the variable, when the answer URL is missing", async () => {
    writeModule(`export default {
  name: "mine",
  label: "Mine",
  connection: { baseUrl: { answer: { required: true, env: ["ANSWERING_URL"] } } },
  answer: { run: async (query) => ({ answer: query, citations: [] }) },
};
`);
    writeConfig({ provider: { search: "searxng", fetch: "http", answer: "mine" } });
    const { captured } = await registerAndCapture();

    await expect(ask(captured)).rejects.toThrow(
      'Provider "mine" needs an answer base URL (set ANSWERING_URL). Run /webbox config to configure it.',
    );
  });
});
