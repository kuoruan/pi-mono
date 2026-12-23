/**
 * `/webbox`: the interactive command, its slot picker and its `status`
 * report.
 *
 * Registration and tool behaviour live in `index.test.ts`; search adapters in
 * `search-providers.test.ts`.
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, type vi } from "vitest";

import { providerModulesDir } from "#src/catalog/module-loader.ts";
import { getConfigPath } from "#src/config/config.ts";
import { OLLAMA_DEFAULT_URL } from "#src/providers/ollama.ts";
import { SEARXNG_DEFAULT_URL } from "#src/providers/searxng.ts";

import { writeConfig } from "./support/config.ts";
import { runWebboxCommand, answerSelects, createMockCtx, type MockCtx } from "./support/pi.ts";
import { registerAndCapture, type RegisteredLoad } from "./support/register.ts";

const CONFIG_PATH = getConfigPath();
type Mock = ReturnType<typeof vi.fn>;

/** One `notify` call: the message and the level it was shown at. */
type NotifyCall = [message: string, level?: "info" | "warning" | "error"];

/** Which provider the picker offered under a label: the option's own object. */
interface ProviderChoice {
  name: string;
}

/** The saved file, shaped enough for the assertions below. */
interface SavedConfig {
  provider?: unknown;
  apiKeys?: Record<string, string>;
  baseUrls?: Record<string, string>;
  otherField?: string;
  interceptors?: Record<string, unknown>;
}

function readConfig(): SavedConfig {
  return JSON.parse(readFileSync(CONFIG_PATH, "utf-8")) as SavedConfig;
}

function labelsOf(ctx: MockCtx, call = 0): string[] {
  return ctx.ui.select.mock.calls[call][1];
}

function notifyMessages(ctx: MockCtx): NotifyCall[] {
  return ctx.ui.notify.mock.calls;
}

/**
 * Runs `/webbox status` and returns the report.
 *
 * @param captured - The tools and commands this load registered.
 * @returns The report text.
 */
async function showReport(captured: RegisteredLoad["captured"]): Promise<string> {
  const ctx = createMockCtx({ hasUI: true });
  await runWebboxCommand(captured, "status", ctx);
  return notifyMessages(ctx)[0]?.[0] ?? "";
}

beforeEach(() => {
  rmSync(CONFIG_PATH, { force: true });
});

describe("/webbox command", () => {
  it("refuses to configure without a UI, and points at the read-only report", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: false });
    await runWebboxCommand(captured, "config", ctx);
    expect(ctx.ui.notify).toHaveBeenCalledWith(expect.stringContaining("interactive"), "error");
    expect(notifyMessages(ctx)[0]?.[0]).toContain("/webbox status");
  });

  it("bare command reports the bindings and the commands, and writes nothing", async () => {
    writeConfig({ provider: { search: "brave", fetch: "http" } });
    const before = readFileSync(CONFIG_PATH, "utf8");
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: false });
    await runWebboxCommand(captured, "", ctx);

    const [message, level] = notifyMessages(ctx)[0] ?? [];
    expect(level).toBe("info");
    expect(message).toContain("search provider: brave (source: config)");
    expect(message).toContain("fetch provider: http (source: config)");
    expect(message).toContain("/webbox status · config · providers · help");
    expect(ctx.ui.input.mock.calls).toHaveLength(0);
    expect(readFileSync(CONFIG_PATH, "utf8")).toBe(before);
  });

  it.each([[""], ["status"], ["providers"], ["help"]])(
    "answers %j without a UI, and never writes the file",
    async (args) => {
      writeConfig({ provider: { search: "tavily" }, apiKeys: { tavily: "tvly-secret" } });
      const before = readFileSync(CONFIG_PATH, "utf8");
      const { captured } = await registerAndCapture();
      const ctx = createMockCtx({ hasUI: false });
      await runWebboxCommand(captured, args, ctx);

      expect(notifyMessages(ctx)).toHaveLength(1);
      expect(notifyMessages(ctx)[0]?.[1]).toBe("info");
      expect(ctx.ui.input.mock.calls).toHaveLength(0);
      expect(ctx.ui.select.mock.calls).toHaveLength(0);
      expect(readFileSync(CONFIG_PATH, "utf8")).toBe(before);
    },
  );

  it("status shows a configured provider chain without a separate fallback block", async () => {
    writeConfig({
      provider: { search: ["brave", "exa"], fetch: ["http", "jina"] },
      apiKeys: { exa: "exa-key", jina: "jina-key" },
    });
    const { captured } = await registerAndCapture();
    const report = await showReport(captured);
    expect(report).toContain("search provider: brave → exa (source: config)");
    expect(report).toContain("fetch provider: http → jina (source: config)");
    expect(report).toContain("search fallback exa: ready");
    expect(report).toContain("fetch fallback jina: ready");
    expect(report).not.toContain("fetch fallback:");
  });

  it("providers never prints a credential or a base URL value", async () => {
    writeConfig({
      apiKeys: { tavily: "tvly-supersecret" },
      baseUrls: { ollama: "http://user:secret@ollama.test:11434" },
    });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: false });
    await runWebboxCommand(captured, "providers", ctx);

    const message = notifyMessages(ctx)[0]?.[0] ?? "";
    for (const secret of ["tvly-supersecret", "secret", "user:", "ollama.test", "11434"]) {
      expect(message).not.toContain(secret);
    }
  });

  it("providers lists what each built-in can do and what it still needs", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: false });
    await runWebboxCommand(captured, "providers", ctx);

    const [message, level] = notifyMessages(ctx)[0] ?? [];
    expect(level).toBe("info");
    expect(message).toContain("brave: search — missing API key (BRAVE_SEARCH_API_KEY)");
    expect(message).toContain("tavily: search, fetch");
    expect(message).toContain("http: fetch");
    // Answer providers are listed on the same footing as the other slots.
    expect(message).toContain("grok: answer — missing API key (XAI_API_KEY)");
    expect(message).toContain("gemini: answer — missing API key (GEMINI_API_KEY)");
    // A list of names and requirements, never a credential.
    expect(message).not.toContain("***");
  });

  it("help states the commands and when a save takes effect", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: false });
    await runWebboxCommand(captured, "help", ctx);

    const message = notifyMessages(ctx)[0]?.[0] ?? "";
    expect(message).toContain("/webbox providers");
    expect(message).toContain("applies immediately");
  });

  it.each([
    ["bogus"],
    ["--show"],
    ["status extra"],
    ["config extra"],
    ["providers extra"],
    ["help extra"],
    ["__proto__"],
    ["constructor"],
    ["toString"],
  ])("answers %j with the usage line instead of configuring", async (args) => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    await runWebboxCommand(captured, args, ctx);

    expect(notifyMessages(ctx)).toEqual([
      [
        "Usage: /webbox, /webbox status, /webbox config, /webbox providers, /webbox help",
        "warning",
      ],
    ]);
    expect(ctx.ui.input.mock.calls).toHaveLength(0);
    // Nothing was written: a typo must not start rewriting the file.
    expect(() => readFileSync(CONFIG_PATH, "utf8")).toThrow(/ENOENT/);
  });

  it("completes the subcommands and stops after the first word", async () => {
    const { captured } = await registerAndCapture();
    const complete = captured.commands.get("webbox")?.getArgumentCompletions;
    // The host also allows an async completion, so resolve rather than cast.
    const items = async (prefix: string) => (await complete?.(prefix)) ?? null;
    const names = async (prefix: string) => (await items(prefix))?.map((item) => item.value);

    expect(await names("")).toEqual(["status", "config", "providers", "help"]);
    expect(await names("sta")).toEqual(["status"]);
    expect(await names("c")).toEqual(["config"]);
    expect(await items("status ")).toBeNull();
    expect(await items("status second")).toBeNull();
    expect((await items("status"))?.[0]?.description).toBe(
      "full report: slots, credentials, proxy, modules, interceptors",
    );
  });

  it("two-step: a provider for each slot, then the key that provider declares", async () => {
    writeConfig({ otherField: "keep" });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Tavily", "Built-in HTTP", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("  tavily-key  ");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig()).toEqual({
      provider: { search: "tavily", fetch: "http", answer: null },
      apiKeys: { tavily: "tavily-key" },
      otherField: "keep",
    });
  });

  it("asks a shared provider once, not once per slot", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Tavily", "Tavily", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("only-key");
    await runWebboxCommand(captured, "config", ctx);

    expect(ctx.ui.input.mock.calls).toHaveLength(1);
    expect(readConfig().apiKeys).toEqual({ tavily: "only-key" });
  });

  it("asks one question per declared field, not per slot", async () => {
    // Tavily declares only a key and can serve search and fetch, so repeated Tavily picks
    // still ask once; Ollama declares a URL and a key and can serve both, so it
    // asks twice.
    for (const [provider, expected] of [
      ["Tavily", 1],
      ["Ollama", 2],
    ] as const) {
      rmSync(CONFIG_PATH, { force: true });
      const { captured } = await registerAndCapture();
      const ctx = createMockCtx({ hasUI: true });
      answerSelects(ctx, provider, provider, "None (disables web_answer)");
      for (let i = 0; i < expected; i += 1) ctx.ui.input.mockResolvedValueOnce("");
      await runWebboxCommand(captured, "config", ctx);
      expect(ctx.ui.input.mock.calls).toHaveLength(expected);
    }
  });

  it("keeps a configured provider chain when its current primary is re-selected", async () => {
    writeConfig({
      provider: { search: ["brave", "exa"], fetch: "http", answer: null },
      apiKeys: { brave: "brave-key", exa: "exa-key" },
    });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(
      ctx,
      "Brave (configured) — chain: brave → exa",
      "Built-in HTTP",
      "None (disables web_answer)",
    );
    ctx.ui.input.mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);
    expect(readConfig().provider).toEqual({
      search: ["brave", "exa"],
      fetch: "http",
      answer: null,
    });
  });

  it("reports what was selected in the success message", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Tavily", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("k");
    await runWebboxCommand(captured, "config", ctx);
    expect(
      notifyMessages(ctx).some(([msg]) =>
        msg.startsWith("Saved: search = Tavily, fetch = disabled"),
      ),
    ).toBe(true);
  });

  it("search slot cancelled leaves config untouched", async () => {
    writeConfig({ otherField: "existing" });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    ctx.ui.select.mockResolvedValueOnce(undefined);
    await runWebboxCommand(captured, "config", ctx);
    expect(readConfig().otherField).toBe("existing");
  });

  it("fetch slot cancelled leaves config untouched", async () => {
    writeConfig({ otherField: "existing" });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Tavily", undefined, "None (disables web_answer)");
    await runWebboxCommand(captured, "config", ctx);
    expect(readConfig()).toEqual({ otherField: "existing" });
  });

  it("input cancelled after the picks leaves config untouched", async () => {
    writeConfig({ otherField: "existing" });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Serper", "Built-in HTTP", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce(undefined);
    await runWebboxCommand(captured, "config", ctx);
    expect(readConfig()).toEqual({ otherField: "existing" });
  });

  it("empty input keeps what is stored and saves the selection", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Exa", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("   ");
    await runWebboxCommand(captured, "config", ctx);

    const saved = readConfig();
    // The disabled fetch slot is written as `null`; the search slot keeps the name.
    expect(saved.provider).toEqual({ search: "exa", fetch: null, answer: null });
    // No key invented: the tool reports the missing one before it runs.
    expect(saved.apiKeys).toBeUndefined();
  });

  it("empty input keeps an existing key", async () => {
    writeConfig({ provider: "brave", apiKeys: { brave: "brave-key", exa: "exa-key" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Exa", "Tavily", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("").mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);
    const saved = readConfig();
    expect(saved.provider).toEqual({ search: "exa", fetch: "tavily", answer: null });
    expect(saved.apiKeys).toEqual({ exa: "exa-key", brave: "brave-key" });
  });

  it("a single '-' clears the stored key", async () => {
    writeConfig({ provider: "brave", apiKeys: { brave: "brave-key" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("-");
    await runWebboxCommand(captured, "config", ctx);
    expect(readConfig().apiKeys).toEqual({});
  });

  it("lists the slot's provider first, then its disable row, then the rest", async () => {
    writeConfig({ provider: "exa", apiKeys: { exa: "exa-key" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    ctx.ui.select.mockResolvedValueOnce(undefined);
    await runWebboxCommand(captured, "config", ctx);

    expect(labelsOf(ctx)).toEqual([
      "Exa (configured)",
      "None (disables web_search)",
      "Brave (no API key)",
      "DuckDuckGo (configured)",
      "Mwmbl (configured)",
      "Tavily (no API key)",
      "Serper (no API key)",
      "You.com (no API key)",
      "Jina (no API key)",
      "Firecrawl (no API key)",
      "FastCRW (no API key)",
      "Perplexity (no API key)",
      "Kagi (no API key)",
      "Parallel (no API key)",
      "Linkup (no API key)",
      "SearXNG (configured)",
      "Ollama (configured)",
      "DeepSeek (no API key)",
      "Kimi (no API key)",
      "Z.AI (no API key)",
      "Baidu (no API key)",
      "Doubao (no API key)",
      "MiniMax (no API key)",
    ]);
  });

  it("starts a disabled slot on its disable row and still lists every provider", async () => {
    writeConfig({ provider: { search: null } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    ctx.ui.select.mockResolvedValueOnce(undefined);
    await runWebboxCommand(captured, "config", ctx);

    expect(labelsOf(ctx, 0)[0]).toBe("None (disables web_search)");
    expect(labelsOf(ctx, 0)).toContain("Exa (no API key)");
  });

  it("marks a provider by its declaration: configured, or what it still needs", async () => {
    writeConfig({ provider: "exa", apiKeys: { exa: "exa-key", brave: "brave-key" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    ctx.ui.select.mockResolvedValueOnce(undefined);
    await runWebboxCommand(captured, "config", ctx);
    const labels = labelsOf(ctx);
    expect(labels[0]).toBe("Exa (configured)");
    expect(labels).toContain("Brave (configured)");
    expect(labels).toContain("Tavily (no API key)");
    // A declared default URL satisfies a required base URL.
    expect(labels).toContain("SearXNG (configured)");
    expect(labels).toContain("Ollama (configured)");
  });

  it("marks provider as (configured) when key is in env var", async () => {
    process.env.JINA_API_KEY = "env-jina-key";
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    ctx.ui.select.mockResolvedValueOnce(undefined);
    await runWebboxCommand(captured, "config", ctx);
    expect(labelsOf(ctx)).toContain("Jina (configured)");
  });

  it("asks for a split provider's URL under the capability that uses it", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "None (disables web_search)", "Jina", "None (disables web_answer)");
    // URL first, then the key: the URL is stored under `fetch`, which is the
    // only capability Jina declares one for.
    ctx.ui.input.mockResolvedValueOnce("http://reader.test:3000").mockResolvedValueOnce("jina-key");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().baseUrls).toEqual({ jina: { fetch: "http://reader.test:3000" } });
    expect(readConfig().apiKeys).toEqual({ jina: "jina-key" });
    expect(ctx.ui.input.mock.calls[0][0]).toBe(
      "Jina fetch base URL — Leave blank to use the default URL.",
    );
  });

  it("keeps the stored per-capability URL when the answer is empty", async () => {
    writeConfig({ baseUrls: { jina: { fetch: "http://stored.test:3000" } } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "None (disables web_search)", "Jina", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("").mockResolvedValueOnce("jina-key");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().baseUrls).toEqual({ jina: { fetch: "http://stored.test:3000" } });
  });

  it("says in each title what a blank answer does", async () => {
    // The host's input dialog draws the title and drops the placeholder, so a
    // prompt that does not say it leaves "Enter" reading as "fill this in again".
    writeConfig({
      baseUrls: { jina: { fetch: "http://stored.test:3000" } },
      apiKeys: { jina: "jina-stored-key" },
    });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "None (disables web_search)", "Jina", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("").mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);

    expect(ctx.ui.input.mock.calls.map(([title]) => title)).toEqual([
      'Jina fetch base URL — Leave blank to keep the current value. Type "-" to clear it.',
      'Jina API key — Leave blank to keep the current value. Type "-" to clear it.',
    ]);
    // Two bare Enters write nothing: what "keep" means is no write at all.
    expect(readConfig().baseUrls).toEqual({ jina: { fetch: "http://stored.test:3000" } });
    expect(readConfig().apiKeys).toEqual({ jina: "jina-stored-key" });
  });

  it("clears a per-capability URL without leaving an empty entry", async () => {
    writeConfig({ baseUrls: { jina: { fetch: "http://stored.test:3000" } } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "None (disables web_search)", "Jina", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("-").mockResolvedValueOnce("jina-key");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().baseUrls).toEqual({});
  });

  it("lets an unusable configured URL be replaced", async () => {
    writeConfig({ baseUrls: { searxng: "not a url" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "SearXNG", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("http://fixed.test:8080");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().baseUrls).toEqual({ searxng: "http://fixed.test:8080" });
    // The invalid value is reported before the prompt, not after the save.
    expect(notifyMessages(ctx).map(([msg]) => msg)).toContain(
      "SearXNG base URL in the config is not an http(s) URL. Enter a new one, or - to clear it.",
    );
  });

  it("lets an unusable configured URL be cleared", async () => {
    writeConfig({ baseUrls: { searxng: "not a url" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "SearXNG", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("-");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().baseUrls).toEqual({});
  });

  it("marks a provider whose configured URL is unusable", async () => {
    writeConfig({ baseUrls: { searxng: "not a url" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    ctx.ui.select.mockResolvedValueOnce(undefined);
    await runWebboxCommand(captured, "config", ctx);
    expect(labelsOf(ctx)).toContain("SearXNG (no valid base URL)");
  });

  it("puts DuckDuckGo first when no provider is configured", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    ctx.ui.select.mockResolvedValueOnce(undefined);
    await runWebboxCommand(captured, "config", ctx);
    expect(labelsOf(ctx)[0]).toBe("DuckDuckGo (configured)");
  });

  it("saves both slots as null when both are disabled", async () => {
    writeConfig({ provider: "brave", apiKeys: { brave: "k" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(
      ctx,
      "None (disables web_search)",
      "None (disables web_fetch)",
      "None (disables web_answer)",
    );
    await runWebboxCommand(captured, "config", ctx);

    expect(notifyMessages(ctx).some(([, level]) => level === "error")).toBe(false);
    // `null` is the only way to say "off": an omitted field means "default".
    expect(readConfig().provider).toEqual({ search: null, fetch: null, answer: null });
  });

  it("shows a broken slot as broken and keeps it when Enter is pressed", async () => {
    // `brave` cannot fetch, so that slot is a config error. Pressing Enter on the
    // pre-selected row must keep the stored value rather than rewrite it as
    // `null` — a disabled tool would hide the mistake instead of reporting it.
    // The other slot moves at the same time, so the save has to have happened.
    writeConfig({ provider: { search: "brave", fetch: "brave" }, apiKeys: { brave: "k" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(
      ctx,
      "Tavily",
      '(keep invalid: Provider "brave" cannot fetch)',
      "None (disables web_answer)",
    );
    ctx.ui.input.mockResolvedValueOnce("tvly-key");
    await runWebboxCommand(captured, "config", ctx);

    expect(labelsOf(ctx, 1)[0]).toBe('(keep invalid: Provider "brave" cannot fetch)');
    // Saved: the search slot moved, the broken fetch value survived verbatim.
    expect(notifyMessages(ctx).some(([, level]) => level === "error")).toBe(false);
    expect(readConfig()).toMatchObject({
      provider: { search: "tavily", fetch: "brave", answer: null },
      apiKeys: { brave: "k", tavily: "tvly-key" },
    });
    const saved = notifyMessages(ctx)
      .map(([msg]) => msg)
      .join("\n");
    expect(saved).toContain("fetch = invalid (kept: brave)");
    expect(saved).not.toContain("fetch = disabled");
  });

  it("fixes a broken slot when the user picks a provider that can serve it", async () => {
    writeConfig({ provider: { search: "brave", fetch: "brave" }, apiKeys: { brave: "k" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "Built-in HTTP", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().provider).toEqual({ search: "brave", fetch: "http", answer: null });
  });

  it("is the way back from both slots disabled", async () => {
    writeConfig({ provider: { search: null, fetch: null } });
    const { captured } = await registerAndCapture();
    expect([...captured.tools.keys()]).toEqual([]);

    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "Built-in HTTP", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("k");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().provider).toEqual({ search: "brave", fetch: "http", answer: null });
    // A set change cannot register tools, so the session stays empty and the
    // user is told to restart — but the saved config is a working one.
    expect([...captured.tools.keys()]).toEqual([]);
    expect(notifyMessages(ctx).some(([msg]) => /Restart Pi/.test(msg))).toBe(true);

    // `status` separates what is live from what the next load brings.
    const show = await showReport(captured);
    expect(show).toContain("search provider: brave (source: config)");
    expect(show).toContain("fetch provider: http (source: config)");
    expect(show).toContain("in effect now: search = (not registered), fetch = (not registered)");
    expect(show).toContain("on next load: search = brave, fetch = http");

    // The next load really does come back with both tools.
    const reloaded = await registerAndCapture();
    expect([...reloaded.captured.tools.keys()]).toEqual(["web_search", "web_fetch"]);
  });

  it("marks disabling the last remaining tool as pending until the next load", async () => {
    writeConfig({ provider: { search: "brave", fetch: null }, apiKeys: { brave: "k" } });
    const { captured } = await registerAndCapture();
    expect([...captured.tools.keys()]).toEqual(["web_search"]);

    const ctx = createMockCtx({ hasUI: true });
    // Both slots are always asked; the fetch slot is already off.
    answerSelects(
      ctx,
      "None (disables web_search)",
      "None (disables web_fetch)",
      "None (disables web_answer)",
    );
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().provider).toEqual({ search: null, fetch: null, answer: null });
    expect(notifyMessages(ctx).some(([msg]) => /Restart Pi/.test(msg))).toBe(true);
    const show = await showReport(captured);
    expect(show).toContain("in effect now: search = brave, fetch = (not registered)");
    expect(show).toContain("on next load: search = (not registered), fetch = (not registered)");
  });

  it("keeps an answer-only save pending until the next load", async () => {
    writeConfig({ provider: { search: "brave", fetch: "http" } });
    const { captured } = await registerAndCapture();
    expect(captured.tools.get("web_answer")).toBeUndefined();

    process.env.XAI_API_KEY = "xai-key";
    const ctx = createMockCtx({ hasUI: true });
    // The existing slots keep their config; only the answer slot moves.
    answerSelects(ctx, "Brave", "Built-in HTTP", "Grok");
    ctx.ui.input.mockResolvedValue("xai-key");
    await runWebboxCommand(captured, "config", ctx);

    // A new tool cannot register into a running load, so this one needs a restart…
    expect(notifyMessages(ctx).some(([msg]) => /Restart Pi/.test(msg))).toBe(true);
    const show = await showReport(captured);
    expect(show).toContain("answer provider: grok (source: config)");
    // …and until then the report names the answer slot as pending, not as live.
    expect(show).toContain("on next load: search = brave, fetch = http, answer = grok");
    expect(show).toContain(
      "in effect now: search = brave, fetch = http, answer = (not registered)",
    );
  });

  it("re-registers every registered schema-bearing tool when the save keeps the tool set", async () => {
    const { pi, captured } = await registerAndCapture();
    const before = (pi.registerTool as Mock).mock.calls.length;
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Tavily", "Built-in HTTP", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("k");
    await runWebboxCommand(captured, "config", ctx);

    // Every schema-carrying tool has its provider enum rebuilt; the answer
    // slot is not registered in this session, so its refresher is absent.
    const registered = (pi.registerTool as Mock).mock.calls
      .slice(before)
      .map((call) => (call[0] as ProviderChoice).name);
    expect(registered).toEqual(["web_search", "web_fetch"]);
    expect(notifyMessages(ctx).some(([msg]) => msg.includes("Restart Pi"))).toBe(false);

    const searchTool = captured.tools.get("web_search");
    const searchSchema = searchTool
      ? (searchTool.parameters as unknown as {
          properties: { provider?: { enum?: string[]; description?: string } };
        })
      : undefined;
    const searchProvider = searchSchema?.properties.provider;
    expect(searchProvider?.enum).toContain("tavily");
    expect(searchProvider?.description).toContain("the call uses tavily (config)");
  });

  it("re-registers web_search, web_fetch and web_answer together after a same-set save", async () => {
    writeConfig({
      provider: { search: "brave", fetch: "http", answer: "grok" },
      apiKeys: { brave: "b", grok: "g" },
    });
    const { pi, captured } = await registerAndCapture();
    expect([...captured.tools.keys()]).toEqual(["web_search", "web_fetch", "web_answer"]);
    const before = (pi.registerTool as Mock).mock.calls.length;
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "Built-in HTTP", "Grok");
    ctx.ui.input.mockResolvedValueOnce("").mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);

    const registered = (pi.registerTool as Mock).mock.calls
      .slice(before)
      .map((call) => (call[0] as ProviderChoice).name);
    expect(registered).toEqual(["web_search", "web_fetch", "web_answer"]);
    expect(notifyMessages(ctx).some(([msg]) => msg.includes("Restart Pi"))).toBe(false);
  });

  it("says a restart is needed when the save changes the tool set", async () => {
    // `fetch: null` disables web_fetch at load, so this save turns it on and
    // registration cannot carry that change; a restart has to.
    writeConfig({ provider: { search: "brave", fetch: null }, apiKeys: { brave: "k" } });
    const { pi, captured } = await registerAndCapture();
    const before = (pi.registerTool as Mock).mock.calls.length;
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "Tavily", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("").mockResolvedValueOnce("k");
    await runWebboxCommand(captured, "config", ctx);

    expect((pi.registerTool as Mock).mock.calls.length).toBe(before);
    expect(notifyMessages(ctx).some(([msg]) => /Restart Pi/.test(msg))).toBe(true);
    // The session keeps what it registered at load: the change is pending, and
    // `status` says so instead of pretending it landed.
    const show = await showReport(captured);
    expect(show).toContain("in effect now: search = brave, fetch = (not registered)");
    expect(show).toContain("on next load: search = brave, fetch = tavily");
  });

  it("applies a same-set save to the running session, including web_fetch", async () => {
    const { pi, captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "Tavily", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("brave-key").mockResolvedValueOnce("tavily-key");
    const before = (pi.registerTool as Mock).mock.calls.length;
    await runWebboxCommand(captured, "config", ctx);

    const registered = (pi.registerTool as Mock).mock.calls
      .slice(before)
      .map((call) => (call[0] as ProviderChoice).name);
    expect(registered).toEqual(["web_search", "web_fetch"]);

    const show = await showReport(captured);
    expect(show).toContain("fetch provider: tavily");
    expect(show).not.toContain("in effect now:");
  });

  it("notifies error and skips 'Saved …' when the underlying write fails", async () => {
    // Force the write to fail by placing a directory at CONFIG_PATH so
    // writeFileSync throws EISDIR. This drives the same control flow that disk
    // full / EACCES / EROFS would in production.
    if (process.platform === "win32") return;
    mkdirSync(CONFIG_PATH, { recursive: true });
    try {
      const { captured } = await registerAndCapture();
      const ctx = createMockCtx({ hasUI: true });
      answerSelects(ctx, "Brave", "None (disables web_fetch)", "None (disables web_answer)");
      ctx.ui.input.mockResolvedValueOnce("new-key");
      await runWebboxCommand(captured, "config", ctx);

      const notified = notifyMessages(ctx);
      expect(notified.some(([msg, level]) => /Failed to save/.test(msg) && level === "error")).toBe(
        true,
      );
      expect(notified.some(([msg]) => msg.startsWith("Saved"))).toBe(false);

      // A failed save must not move the session: the tool keeps the provider it
      // was registered with, and `status` reports no pending change.
      const show = await showReport(captured);
      expect(show).toContain("search provider: duckduckgo");
      expect(show).not.toContain("in effect now:");
    } finally {
      rmSync(CONFIG_PATH, { recursive: true, force: true });
    }
  });
});

// Ollama declares a base URL (with a default) and an optional key, SearXNG only
// the base URL; the prompts follow the declaration instead of a per-provider
// callback.
describe("/webbox command — self-hosted declarations", () => {
  it("prompts the URL only, and persists it", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "SearXNG", "None (disables web_fetch)", "None (disables web_answer)");
    const inputs = ctx.ui.input;
    inputs.mockResolvedValueOnce("http://my-searx:8080");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig()).toMatchObject({
      provider: { search: "searxng", fetch: null, answer: null },
      baseUrls: { searxng: "http://my-searx:8080" },
    });
    expect(inputs.mock.calls).toHaveLength(1);
    expect(String(inputs.mock.calls[0][0])).toMatch(/URL/i);
  });

  it("empty URL input keeps the default and writes no URL", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "SearXNG", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);
    const saved = readConfig();
    expect(saved.provider).toEqual({ search: "searxng", fetch: null, answer: null });
    // The declared default is resolved at read time; the file stays clean.
    expect(saved.baseUrls).toBeUndefined();
    expect(saved.apiKeys).toBeUndefined();
  });

  it("'-' clears a stored URL", async () => {
    writeConfig({ provider: "searxng", baseUrls: { searxng: "http://existing:8080" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "SearXNG", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("-");
    await runWebboxCommand(captured, "config", ctx);
    expect(readConfig().baseUrls).toEqual({});
  });

  it("URL cancel (undefined) leaves config untouched", async () => {
    writeConfig({ provider: "brave", otherField: "existing" });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "SearXNG", "Built-in HTTP", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce(undefined);
    await runWebboxCommand(captured, "config", ctx);
    expect(readConfig()).toMatchObject({ provider: "brave", otherField: "existing" });
  });

  it("keeps existing URL and key when both inputs are empty", async () => {
    writeConfig({
      provider: "firecrawl",
      baseUrls: { firecrawl: "http://existing:8080" },
      apiKeys: { firecrawl: "existing-key" },
    });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Firecrawl", "Firecrawl", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("").mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);
    const saved = readConfig();
    expect(saved.baseUrls?.firecrawl).toBe("http://existing:8080");
    expect(saved.apiKeys?.firecrawl).toBe("existing-key");
  });

  it("reports a value supplied by the environment instead of asking for it", async () => {
    process.env.SEARXNG_URL = "http://env-searx:8080";
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "SearXNG", "None (disables web_fetch)", "None (disables web_answer)");
    await runWebboxCommand(captured, "config", ctx);

    expect(ctx.ui.input.mock.calls).toHaveLength(0);
    expect(notifyMessages(ctx).map(([msg]) => msg)).toContain(
      "SearXNG base URL is set by SEARXNG_URL. Unset it to edit here.",
    );
    // Nothing written: an env var would shadow it anyway.
    expect(readConfig().baseUrls).toBeUndefined();
    expect(readConfig().apiKeys).toBeUndefined();
  });

  it("warns that a selected provider is still missing a required field", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Tavily", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);

    expect(
      notifyMessages(ctx).some(
        ([msg, level]) =>
          /Provider "tavily" needs an API key \(set TAVILY_API_KEY\)/.test(msg) &&
          level === "error",
      ),
    ).toBe(true);
    // Still saved: it can be configured later, and the tool names the gap.
    expect(readConfig().provider).toEqual({ search: "tavily", fetch: null, answer: null });
  });

  it("prompts Ollama's URL then optional key, and persists both", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Ollama", "None (disables web_fetch)", "None (disables web_answer)");
    const inputs = ctx.ui.input;
    inputs.mockResolvedValueOnce("http://my-ollama:11434").mockResolvedValueOnce("my-api-key");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig()).toMatchObject({
      provider: { search: "ollama", fetch: null, answer: null },
      baseUrls: { ollama: "http://my-ollama:11434" },
      apiKeys: { ollama: "my-api-key" },
    });
    expect(inputs.mock.calls).toHaveLength(2);
  });

  it("empty Ollama URL input keeps the default and leaves the key unset", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Ollama", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("").mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);
    const saved = readConfig();
    expect(saved.provider).toEqual({ search: "ollama", fetch: null, answer: null });
    expect(saved.baseUrls).toBeUndefined();
    expect(saved.apiKeys).toBeUndefined();
  });
});

describe("formatShowConfigMessage — provider report", () => {
  it("masks keys from both tiers and never prints them", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "sk-live-abcdefghijklmnop";
    writeConfig({ provider: "brave", apiKeys: { tavily: "tk-cfg-abcdefghijklmnop" } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);

    expect(msg).toContain("search provider: brave (source: config)");
    expect(msg).toContain('fetch provider: http (source: fallback — "brave" cannot fetch)');
    expect(msg).toContain("api key sk-l...mnop (source: env)");
    expect(msg).toContain("api key tk-c...mnop (source: config)");
    expect(msg).not.toContain("abcdefghijklmnop");
  });

  it("reports a configured URL that is not http(s) as invalid, not ready", async () => {
    writeConfig({ baseUrls: { searxng: "not a url" } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("searxng: base URL invalid (source: config)");
    expect(msg).toContain("missing valid base URL");
    expect(msg).not.toContain("not a url");
  });

  it("masks a short key whole instead of revealing every character", async () => {
    process.env.BRAVE_SEARCH_API_KEY = "sk-1234";
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    const braveLine = msg
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("brave: "));
    expect(braveLine).toBe("brave: api key *** (source: env)");
    expect(braveLine).not.toMatch(/sk-1|1234/);
  });

  it("reports 'unset' and what is missing when nothing is configured", async () => {
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    const braveLine = msg
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("brave: "));
    expect(braveLine).toBe("brave: missing API key (BRAVE_SEARCH_API_KEY)");
  });

  it("keeps the report's sections in the one order it states", async () => {
    // The section order and the blank line before each one live in one place;
    // nothing else in this file would notice if a section moved or lost its gap.
    writeConfig({ headers: { http: { api: { "X-Trace": "1" } } } });
    mkdirSync(providerModulesDir(), { recursive: true });
    writeFileSync(join(providerModulesDir(), "broken.ts"), 'throw new Error("nope");\n');
    const { captured } = await registerAndCapture();
    const lines = (await showReport(captured)).split("\n");

    const at = (heading: string): number => lines.indexOf(heading);
    const headings = ["providers:", "Skipped provider modules:", "URL interceptors:"];
    for (const heading of headings) {
      expect(at(heading)).toBeGreaterThan(0);
      expect(lines[at(heading) - 1]).toBe("");
    }
    expect(at("providers:")).toBeLessThan(at("Skipped provider modules:"));
    expect(at("Skipped provider modules:")).toBeLessThan(at("URL interceptors:"));

    // A provider configured only through headers is listed after the rows that
    // have a connection, not among them.
    const httpLine = lines.findIndex((line) => line.startsWith("  http: headers"));
    expect(httpLine).toBeGreaterThan(at("providers:"));
    expect(httpLine).toBeLessThan(at("Skipped provider modules:"));

    rmSync(providerModulesDir(), { recursive: true, force: true });
  });

  it("keeps an unusable URL's value next to the requirement it fails", async () => {
    writeConfig({ apiKeys: { jina: "jina-key" }, baseUrls: { jina: { search: "not a url" } } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    // Not an "unset" field: the value is there, it is just unusable, so both
    // halves are worth a reader's attention.
    expect(msg).toContain(
      "jina: api key *** (source: config), search base URL invalid (source: config), fetch base URL set (source: default), missing valid search base URL (JINA_SEARCH_URL)",
    );
  });

  it("status names the capability a split provider's URL serves", async () => {
    writeConfig({ apiKeys: { jina: "jina-key" } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain(
      "jina: api key *** (source: config), search base URL set (source: default), fetch base URL set (source: default)",
    );
  });

  it("status surfaces the resolved searxng URL and its source (env)", async () => {
    process.env.SEARXNG_URL = "http://my-searx:8080";
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("searxng: base URL set (source: env)");
  });

  it("status surfaces the resolved searxng URL and its source (config)", async () => {
    writeConfig({ baseUrls: { searxng: "http://config-host:7000" } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("base URL set (source: config)");
  });

  it("reports the declared default as the source, without printing it", async () => {
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("searxng: base URL set (source: default)");
    expect(msg).toContain("ollama: api key unset, base URL set (source: default)");
    expect(msg).not.toContain(SEARXNG_DEFAULT_URL);
    expect(msg).not.toContain(OLLAMA_DEFAULT_URL);
  });

  it("never prints a configured base URL, whatever it carries", async () => {
    writeConfig({ baseUrls: { searxng: "http://user:secret@searx.test:8080/?token=t0k" } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("base URL set (source: config)");
    for (const secret of ["secret", "user:", "searx.test", "t0k"]) {
      expect(msg).not.toContain(secret);
    }
  });

  it("reports only the dropped count when every configured header is unusable", async () => {
    writeConfig({ headers: { brave: { api: { Host: "elsewhere.test", "bad name": "x" } } } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    const braveLine = msg
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.startsWith("brave: "));
    // Nothing was kept, so the line names no map — only what was thrown away.
    expect(braveLine).toBe("brave: missing API key (BRAVE_SEARCH_API_KEY), headers 2 dropped");
  });

  it("reports source: config for both slots of a string config", async () => {
    writeConfig({ provider: "brave" });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("search provider: brave (source: config)");
    // Brave cannot fetch, so the shared string falls back to the built-in HTTP
    // provider — at selection time, and the report says why.
    expect(msg).toContain('fetch provider: http (source: fallback — "brave" cannot fetch)');
  });

  it("reports source: default when neither env nor config is set", async () => {
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("search provider: duckduckgo (source: default)");
    expect(msg).toContain("fetch provider: http (source: default)");
  });

  it("reports a disabled slot as disabled and an omitted one as its default", async () => {
    writeConfig({ provider: { search: null } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("search provider: disabled (set to null)");
    expect(msg).toContain("fetch provider: http (source: default)");

    writeConfig({ provider: { fetch: "exa" } });
    const omitted = await showReport((await registerAndCapture()).captured);
    expect(omitted).toContain("search provider: duckduckgo (source: default)");
    expect(omitted).toContain("fetch provider: exa (source: config)");
  });

  it("flags a saved tool-set change that this session has not applied", async () => {
    const { captured } = await registerAndCapture();
    writeConfig({ provider: { search: "brave", fetch: null }, apiKeys: { brave: "k" } });
    const msg = await showReport(captured);
    expect(msg).toContain("in effect now: search = duckduckgo, fetch = http");
    expect(msg).toContain("on next load: search = brave, fetch = (not registered)");
    expect(msg).toMatch(/restart Pi/i);
  });

  it("reports both slots as unregistered when both are disabled", async () => {
    writeConfig({ provider: { search: null, fetch: null } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("search provider: disabled (set to null)");
    expect(msg).toContain("fetch provider: disabled (set to null)");
    // The file and the session agree, so there is nothing pending to report.
    expect(msg).not.toContain("in effect now:");
  });

  it("reports a slot that names an unknown provider without throwing", async () => {
    writeConfig({ provider: { search: "bogus" } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain('search provider: invalid (Unknown provider: "bogus")');
    // The other slot is unaffected, and `/webbox` still runs.
    expect(msg).toContain("fetch provider: http (source: default)");
  });
});

describe("formatShowConfigMessage — URL interceptors block", () => {
  it("status lists 'github: disabled' with how-to-enable hint when interceptor is off", async () => {
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("URL interceptors:");
    expect(msg).toContain("github: disabled");
    expect(msg).toMatch(/enable.*interceptors.*github.*true/);
  });

  it("status lists 'github: enabled' with token + clonePath when opted in", async () => {
    process.env.GITHUB_TOKEN = "ghp_abcdefgh1234";
    writeConfig({ interceptors: { github: true } });
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    expect(msg).toContain("URL interceptors:");
    expect(msg).toContain("github: enabled");
    // The full mask, not just a prefix: `ghp_` alone would also pass if the
    // implementation printed the token verbatim.
    expect(msg).toContain("GITHUB_TOKEN: ghp_...1234");
    expect(msg).not.toContain("ghp_abcdefgh1234");
    expect(msg).toContain("clonePath:");
    delete process.env.GITHUB_TOKEN;
  });
});

// A module's `connection` — not a per-provider setup callback — decides what
// `/webbox` asks for, so these run against real files the loader imports.
describe("/webbox command — user modules", () => {
  const MODULES = providerModulesDir();

  /**
   * Writes one provider module into the directory the loader scans.
   *
   * @param filename - The file the loader will import.
   * @param body - The module source.
   */
  function writeModule(filename: string, body: string): void {
    mkdirSync(MODULES, { recursive: true });
    writeFileSync(join(MODULES, filename), body, "utf-8");
  }

  const NO_CONNECTION = `export default {
    name: "local",
    label: "Local",
    search: { async run() { return { results: [] }; } },
  };`;

  // Both endpoints separate: the shape a module uses when its search and fetch
  // services are different deployments.
  const SPLIT = `export default {
    name: "local",
    label: "Local",
    connection: {
      baseUrl: {
        search: { required: true, env: ["LOCAL_SEARCH_URL"] },
        fetch: { required: true, env: ["LOCAL_FETCH_URL"] },
      },
    },
    search: { async run() { return { results: [] }; } },
    fetch: { maxBatch: 1, async runMany(urls) { return urls.map((url) => ({ ok: true, url, response: { text: url } })); } },
  };`;

  const URL_ONLY = `export default {
    name: "local",
    label: "Local",
    connection: { baseUrl: { required: true, env: ["LOCAL_SEARCH_URL"] } },
    search: { async run() { return { results: [] }; } },
  };`;

  afterEach(() => {
    rmSync(MODULES, { recursive: true, force: true });
  });

  it("providers lists a user module with no connection, without inventing a requirement", async () => {
    writeModule(
      "local-providers.js",
      `export default {
        name: "localprov",
        label: "Local",
        fetch: { maxBatch: 1, async runMany(urls) { return urls.map((url) => ({ ok: true, url, response: { text: url } })); } },
      };`,
    );
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: false });
    await runWebboxCommand(captured, "providers", ctx);

    const message = notifyMessages(ctx)[0]?.[0] ?? "";
    // Capabilities come from the module, and "needs nothing" stays silent.
    expect(message.endsWith("\n  localprov: fetch")).toBe(true);
    expect(message).not.toContain("localprov: fetch —");
  });

  it("reports each missing split URL with the capability it belongs to", async () => {
    writeModule("local.js", SPLIT);
    const { captured } = await registerAndCapture();
    const msg = await showReport(captured);
    const line = msg
      .split("\n")
      .map((entry) => entry.trim())
      .find((entry) => entry.startsWith("local: "));
    expect(line).toBe(
      "local: missing search base URL (LOCAL_SEARCH_URL), fetch base URL (LOCAL_FETCH_URL)",
    );
  });

  it("round-trips provider names that collide with Object.prototype", async () => {
    // The picker can offer any name a module declares, including `__proto__` and
    // `constructor`. Writing one must create an own property (plain assignment
    // for `__proto__` would set the prototype and the file would drop it), and
    // clearing one must remove it again without touching the others.
    writeModule(
      "proto.js",
      `export default {
        name: "__proto__",
        label: "Proto",
        connection: { apiKey: { required: true } },
        search: { async run() { return { results: [] }; } },
      };`,
    );
    writeModule(
      "ctor.js",
      `export default {
        name: "constructor",
        label: "Ctor",
        connection: { apiKey: { required: true } },
        search: { async run() { return { results: [] }; } },
        fetch: { maxBatch: 1, async runMany(urls) { return urls.map((url) => ({ ok: true, url, response: { text: url } })); } },
      };`,
    );

    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Proto", "Ctor", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("proto-key").mockResolvedValueOnce("ctor-key");
    await runWebboxCommand(captured, "config", ctx);

    const saved = readConfig();
    expect(saved.provider).toEqual({ search: "__proto__", fetch: "constructor", answer: null });
    const apiKeys = saved.apiKeys ?? {};
    expect(Object.hasOwn(apiKeys, "__proto__")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(apiKeys, "__proto__")?.value).toBe("proto-key");
    expect(Object.hasOwn(apiKeys, "constructor")).toBe(true);
    expect(Object.getOwnPropertyDescriptor(apiKeys, "constructor")?.value).toBe("ctor-key");

    // Both survive a reload, beside a normal name.
    writeConfig({ ...saved, apiKeys: { ...apiKeys, brave: "brave-key" } });
    const reloadedKeys = readConfig().apiKeys ?? {};
    expect(reloadedKeys["__proto__"]).toBe("proto-key");
    expect(reloadedKeys["constructor"]).toBe("ctor-key");
    expect(reloadedKeys.brave).toBe("brave-key");

    // Clearing writes the file again: the keys must be gone, not turned into null.
    const reloaded = await registerAndCapture();
    const clearCtx = createMockCtx({ hasUI: true });
    answerSelects(clearCtx, "Proto", "Ctor", "None (disables web_answer)");
    clearCtx.ui.input.mockResolvedValueOnce("-").mockResolvedValueOnce("-");
    await runWebboxCommand(reloaded.captured, "config", clearCtx);

    const clearedKeys = readConfig().apiKeys ?? {};
    expect(Object.hasOwn(clearedKeys, "__proto__")).toBe(false);
    expect(Object.hasOwn(clearedKeys, "constructor")).toBe(false);
    expect(clearedKeys).toEqual({ brave: "brave-key" });
  });

  it("asks nothing for a module that declares no connection", async () => {
    writeModule("local.js", NO_CONNECTION);
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    // A search-only module cannot serve the fetch slot, so that slot keeps the
    // built-in HTTP provider.
    answerSelects(ctx, "Local", "Built-in HTTP", "None (disables web_answer)");
    await runWebboxCommand(captured, "config", ctx);

    expect(ctx.ui.input.mock.calls).toHaveLength(0);
    expect(readConfig().provider).toEqual({ search: "local", fetch: "http", answer: null });
  });

  it("asks for the one field a module declares, then reports it missing", async () => {
    writeModule("local.js", URL_ONLY);
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Local", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("");

    await runWebboxCommand(captured, "config", ctx);

    // One prompt (the URL), no key prompt, and the gap is named.
    expect(ctx.ui.input.mock.calls).toHaveLength(1);
    expect(String(ctx.ui.input.mock.calls[0][0])).toMatch(/base URL/i);
    expect(
      notifyMessages(ctx).some(([msg]) =>
        msg.includes('Provider "local" needs a base URL (set LOCAL_SEARCH_URL)'),
      ),
    ).toBe(true);
  });

  it("refuses a URL that is not http(s) instead of saving it", async () => {
    writeModule("local.js", URL_ONLY);
    writeConfig({ otherField: "existing" });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Local", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("file:///etc/passwd");

    await runWebboxCommand(captured, "config", ctx);

    const saved = readConfig();
    expect(saved.baseUrls).toBeUndefined();
    expect(saved.otherField).toBe("existing");
    const notices = notifyMessages(ctx);
    expect(notices.some(([, level]) => level === "error")).toBe(true);
    expect(notices.some(([msg]) => msg === "Web tools config unchanged")).toBe(false);
  });

  it("saves a valid URL and reports the module as configured", async () => {
    writeModule("local.js", URL_ONLY);
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Local", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("http://local.test:9000");

    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().baseUrls).toEqual({ local: "http://local.test:9000" });
    expect(notifyMessages(ctx).some(([, level]) => level === "error")).toBe(false);
  });

  it("asks only for the capability the chosen slot uses", async () => {
    writeModule("local.js", SPLIT);
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    // The fetch slot keeps the built-in HTTP provider, so the fetch URL this
    // module declares is not what is being set up.
    answerSelects(ctx, "Local", "Built-in HTTP", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("http://search.test:9000");

    await runWebboxCommand(captured, "config", ctx);

    expect(ctx.ui.input.mock.calls).toHaveLength(1);
    expect(String(ctx.ui.input.mock.calls[0][0])).toBe(
      "Local search base URL — Leave blank to keep this field unset.",
    );
    expect(readConfig().baseUrls).toEqual({ local: { search: "http://search.test:9000" } });
    // The fetch URL this flow never asked for is not reported as a failure: the
    // slots that chose this provider do not use it.
    expect(notifyMessages(ctx).some(([, level]) => level === "error")).toBe(false);
  });

  it("names the capability each unset split URL belongs to", async () => {
    writeModule("local.js", SPLIT);
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    // Both halves are required with no default, and the module is used for both
    // slots, so the report has separate requirements to tell apart.
    answerSelects(ctx, "Local", "Local", "None (disables web_answer)");
    // Empty answers keep nothing, so both halves stay unset.
    ctx.ui.input.mockResolvedValue("");
    await runWebboxCommand(captured, "config", ctx);

    const error = notifyMessages(ctx).find(([, level]) => level === "error")?.[0] ?? "";
    expect(error).toBe(
      'Provider "local" needs a search base URL (set LOCAL_SEARCH_URL) and a fetch base URL (set LOCAL_FETCH_URL). Run /webbox config to configure it.',
    );
  });

  it("keeps the other capability's URL when a stored string is edited", async () => {
    writeModule("local.js", SPLIT);
    // A string answers both capabilities, so editing one must not drop the
    // other: expanding it is what keeps the fetch half working.
    writeConfig({ baseUrls: { local: "http://shared.test:9000" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Local", "Local", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("http://search.test:9000").mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().baseUrls).toEqual({
      local: { search: "http://search.test:9000", fetch: "http://shared.test:9000" },
    });
  });

  it("keeps the other capability's URL when one is cleared", async () => {
    writeModule("local.js", SPLIT);
    writeConfig({ baseUrls: { local: "http://shared.test:9000" } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Local", "Local", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("-").mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);

    expect(readConfig().baseUrls).toEqual({ local: { fetch: "http://shared.test:9000" } });
  });

  it("does not prompt for a split provider's URL outside the chosen slot", async () => {
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    // Jina declares separate URLs; the search slot is the only one choosing it, so
    // the reader is never asked for.
    answerSelects(ctx, "Jina", "None (disables web_fetch)", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("http://search.test:9000").mockResolvedValueOnce("jina-key");
    await runWebboxCommand(captured, "config", ctx);

    expect(ctx.ui.input.mock.calls.map(([title]) => title)).toEqual([
      "Jina search base URL — Leave blank to use the default URL.",
      "Jina API key — Leave blank to keep this field unset.",
    ]);
    expect(readConfig().baseUrls).toEqual({ jina: { search: "http://search.test:9000" } });
  });

  it("announces a URL the environment supplies instead of asking", async () => {
    writeModule("local.js", URL_ONLY);
    process.env.LOCAL_SEARCH_URL = "http://env.test:9000";
    try {
      const { captured } = await registerAndCapture();
      const ctx = createMockCtx({ hasUI: true });
      answerSelects(ctx, "Local", "None (disables web_fetch)", "None (disables web_answer)");
      await runWebboxCommand(captured, "config", ctx);

      expect(ctx.ui.input.mock.calls).toHaveLength(0);
      expect(notifyMessages(ctx).some(([msg]) => msg.includes("LOCAL_SEARCH_URL"))).toBe(true);
      expect(readConfig().baseUrls).toBeUndefined();
    } finally {
      delete process.env.LOCAL_SEARCH_URL;
    }
  });
});

describe("/webbox status — the network section", () => {
  it("reports both paths as direct by default", async () => {
    const { captured } = await registerAndCapture();
    const report = await showReport(captured);

    expect(report).toContain("network:\n  api: direct\n  fetch: direct");
  });

  it("names the source, not the address, and says what a proxied fetch gives up", async () => {
    writeConfig({ provider: "brave", proxy: { fetch: "http://proxy.corp:8080" } });
    process.env.BRAVE_SEARCH_API_KEY = "k";
    const { captured } = await registerAndCapture();
    const report = await showReport(captured);

    expect(report).toContain("  fetch: proxy (config) — address checks skipped for proxied hops");
    expect(report).toContain("  api: direct");
    expect(report).not.toContain("proxy.corp");
    delete process.env.BRAVE_SEARCH_API_KEY;
  });

  it("shows env mode and a misconfiguration as they are", async () => {
    writeConfig({ provider: "brave", proxy: { api: "env", fetch: "socks5://proxy.corp:1080" } });
    process.env.BRAVE_SEARCH_API_KEY = "k";
    const { captured } = await registerAndCapture();
    const report = await showReport(captured);

    expect(report).toContain("  api: env (HTTPS_PROXY / HTTP_PROXY, NO_PROXY exempts)");
    expect(report).toContain(
      "  fetch: invalid (unsupported proxy protocol: socks5:) — requests fail",
    );
    delete process.env.BRAVE_SEARCH_API_KEY;
  });
});
