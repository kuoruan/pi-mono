import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { getConfigPath } from "#src/config/config.ts";
import {
  DEFAULT_WEB_FETCH_GUIDELINES,
  DEFAULT_WEB_FETCH_SNIPPET,
  DEFAULT_WEB_SEARCH_GUIDELINES,
  DEFAULT_WEB_SEARCH_SNIPPET,
} from "#src/tools/defaults.ts";

import { writeConfig } from "./support/config.ts";
import { resetVolume } from "./support/memfs.ts";
import { runWebboxCommand, answerSelects, createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";

// The config file lives in the in-memory volume.
vi.mock("node:fs");

const CONFIG_PATH = getConfigPath();

beforeEach(() => {
  resetVolume();
});

describe("pi-webbox guidance overrides", () => {
  it("uses built-in defaults when no config file exists", async () => {
    const { captured } = await registerAndCapture();
    const searchTool = captured.tools.get("web_search")!;
    const fetchTool = captured.tools.get("web_fetch")!;
    expect(searchTool.promptSnippet).toBe(DEFAULT_WEB_SEARCH_SNIPPET);
    expect(searchTool.promptGuidelines).toEqual(DEFAULT_WEB_SEARCH_GUIDELINES);
    expect(fetchTool.promptSnippet).toBe(DEFAULT_WEB_FETCH_SNIPPET);
    expect(fetchTool.promptGuidelines).toEqual(DEFAULT_WEB_FETCH_GUIDELINES);
  });

  it("overrides web_search snippet only, web_fetch uses defaults", async () => {
    writeConfig({ guidance: { search: { promptSnippet: "Custom search snippet" } } });
    const { captured } = await registerAndCapture();
    const searchTool = captured.tools.get("web_search")!;
    const fetchTool = captured.tools.get("web_fetch")!;
    expect(searchTool.promptSnippet).toBe("Custom search snippet");
    expect(searchTool.promptGuidelines).toEqual(DEFAULT_WEB_SEARCH_GUIDELINES);
    expect(fetchTool.promptSnippet).toBe(DEFAULT_WEB_FETCH_SNIPPET);
  });

  it("overrides web_fetch snippet only, web_search uses defaults", async () => {
    writeConfig({ guidance: { fetch: { promptSnippet: "Custom fetch snippet" } } });
    const { captured } = await registerAndCapture();
    const searchTool = captured.tools.get("web_search")!;
    const fetchTool = captured.tools.get("web_fetch")!;
    expect(searchTool.promptSnippet).toBe(DEFAULT_WEB_SEARCH_SNIPPET);
    expect(fetchTool.promptSnippet).toBe("Custom fetch snippet");
  });

  it("overrides both tools independently", async () => {
    writeConfig({
      guidance: {
        search: { promptSnippet: "Search custom", promptGuidelines: ["Rule S"] },
        fetch: { promptSnippet: "Fetch custom", promptGuidelines: ["Rule F"] },
      },
    });
    const { captured } = await registerAndCapture();
    const searchTool = captured.tools.get("web_search")!;
    const fetchTool = captured.tools.get("web_fetch")!;
    expect(searchTool.promptSnippet).toBe("Search custom");
    expect(searchTool.promptGuidelines).toEqual(["Rule S"]);
    expect(fetchTool.promptSnippet).toBe("Fetch custom");
    expect(fetchTool.promptGuidelines).toEqual(["Rule F"]);
  });

  it("falls back to defaults on invalid guidance types", async () => {
    writeConfig({
      guidance: {
        search: { promptSnippet: 123 },
        fetch: { promptGuidelines: "not-array" },
      },
    });
    const { captured } = await registerAndCapture();
    const searchTool = captured.tools.get("web_search")!;
    const fetchTool = captured.tools.get("web_fetch")!;
    expect(searchTool.promptSnippet).toBe(DEFAULT_WEB_SEARCH_SNIPPET);
    expect(fetchTool.promptGuidelines).toEqual(DEFAULT_WEB_FETCH_GUIDELINES);
  });

  it("falls back to defaults on empty promptSnippet", async () => {
    writeConfig({ guidance: { search: { promptSnippet: "" } } });
    const { captured } = await registerAndCapture();
    const searchTool = captured.tools.get("web_search")!;
    expect(searchTool.promptSnippet).toBe(DEFAULT_WEB_SEARCH_SNIPPET);
  });

  it("preserves guidance when saving API key via /webbox", async () => {
    writeConfig({ guidance: { search: { promptSnippet: "Custom" } } });
    const { captured } = await registerAndCapture();
    const ctx = createMockCtx({ hasUI: true });
    answerSelects(ctx, "Brave", "Built-in HTTP", "None (disables web_answer)");
    ctx.ui.input.mockResolvedValueOnce("new-api-key").mockResolvedValueOnce("");
    await runWebboxCommand(captured, "config", ctx);
    const saved = JSON.parse(readFileSync(CONFIG_PATH, "utf-8"));
    expect(saved.provider).toEqual({ search: "brave", fetch: "http", answer: null });
    expect(saved.apiKeys).toEqual({ brave: "new-api-key" });
    expect(saved.guidance).toEqual({ search: { promptSnippet: "Custom" } });
  });
});
