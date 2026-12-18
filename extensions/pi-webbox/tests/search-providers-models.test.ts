/**
 * The search and fetch adapters for model vendors: DeepSeek, Kimi, Z.AI,
 * Baidu, Doubao and MiniMax.
 *
 * Every contract here comes from the vendor's own API reference; no request
 * leaves for a real endpoint, and nothing asserts what an account would see.
 */

import { rmSync } from "node:fs";

import { beforeEach, describe, expect, it } from "vitest";

import { createSearchCallContext } from "#src/catalog/context.ts";
import { getConfigPath } from "#src/config/config.ts";
import { DEEPSEEK_PROVIDER_META } from "#src/providers/deepseek.ts";
import { KIMI_PROVIDER_META } from "#src/providers/kimi.ts";
import type { SearchDetails } from "#src/tools/web-search.ts";

import { writeConfig } from "./support/config.ts";
import { useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";

const CONFIG_PATH = getConfigPath();
const { stubJson } = useProviderServer();

type Captured = Awaited<ReturnType<typeof registerAndCapture>>["captured"];

/**
 * Runs `web_search` once and returns what the tool reported.
 *
 * @param captured - The registered tool set.
 * @param args - The tool arguments.
 * @returns The tool result.
 */
async function search(
  captured: Captured,
  args: { query: string; max_results?: number },
): Promise<{ details: SearchDetails }> {
  const r = await captured.tools
    .get("web_search")
    ?.execute?.("tc", args, undefined, undefined, createMockCtx());
  return r as unknown as { details: SearchDetails };
}

/**
 * Runs `web_fetch` once.
 *
 * @param captured - The registered tool set.
 * @param args - The tool arguments.
 * @returns The tool result.
 */
async function fetchPage(
  captured: Captured,
  args: { url: string; format?: "text" | "markdown" | "raw" },
): Promise<{ content: { text?: string }[] }> {
  const r = await captured.tools
    .get("web_fetch")
    ?.execute?.("tc", args, undefined, undefined, createMockCtx());
  return r as unknown as { content: { text?: string }[] };
}

beforeEach(() => {
  rmSync(CONFIG_PATH, { force: true });
  process.env.DEEPSEEK_API_KEY = "ds-key";
  process.env.MOONSHOT_API_KEY = "kimi-key";
  process.env.ZAI_API_KEY = "zai-key";
  process.env.QIANFAN_API_KEY = "baidu-key";
  process.env.DOUBAO_API_KEY = "doubao-key";
  process.env.MINIMAX_CODE_PLAN_KEY = "minimax-key";
});

describe("deepseek", () => {
  it("posts the query and count to the Search API and maps summary first", async () => {
    writeConfig({ provider: "deepseek" });
    const sent = stubJson((u) => u === "https://api.deepseek.com/v1/tools/search", {
      results: [
        {
          title: "DeepSeek V4",
          url: "https://example.com/v4",
          snippet: "short",
          summary: "the passage written for a model",
        },
        { title: "No summary", url: "https://example.com/b", snippet: "fallback" },
      ],
    });

    const { captured } = await registerAndCapture();
    const r = await search(captured, { query: "deepseek v4", max_results: 3 });

    expect(sent[0].headers.get("Authorization")).toBe("Bearer ds-key");
    expect(JSON.parse(sent[0].body)).toEqual({ query: "deepseek v4", count: 3 });
    expect(r.details.results).toEqual([
      {
        title: "DeepSeek V4",
        url: "https://example.com/v4",
        snippet: "the passage written for a model",
      },
      { title: "No summary", url: "https://example.com/b", snippet: "fallback" },
    ]);
  });

  it("caps count at the tool's max_results ceiling of 10", async () => {
    writeConfig({ provider: "deepseek" });
    const sent = stubJson(() => true, { results: [] });
    const { captured } = await registerAndCapture();
    await search(captured, { query: "x", max_results: 50 });
    expect(JSON.parse(sent[0].body)).toEqual({ query: "x", count: 10 });
  });

  it("clamps count to the API's ceiling of 50 when called directly", async () => {
    const sent = stubJson(() => true, { results: [] });
    await DEEPSEEK_PROVIDER_META.search.run(
      "x",
      createSearchCallContext({ maxResults: 60, creds: { apiKey: "ds-key" }, runtime: {} }),
    );
    expect(JSON.parse(sent[0].body)).toEqual({ query: "x", count: 50 });
  });

  it("wraps non-2xx as 'DeepSeek Search API error (status)'", async () => {
    writeConfig({ provider: "deepseek" });
    stubJson(() => true, { error: "boom" }, 500);
    const { captured } = await registerAndCapture();
    await expect(search(captured, { query: "x" })).rejects.toThrow(
      "DeepSeek Search API error (500)",
    );
  });
});

describe("kimi", () => {
  it("sends text_query to the regional host and maps snippet over text", async () => {
    writeConfig({ provider: "kimi" });
    const sent = stubJson((u) => u === "https://api.moonshot.ai/v1/tools/search", {
      search_results: [
        { title: "Kimi K2", url: "https://example.com/k2", snippet: "snip", text: "body" },
        { title: "No snippet", url: "https://example.com/b", snippet: "", text: "body" },
      ],
    });

    const { captured } = await registerAndCapture();
    const r = await search(captured, { query: "kimi k2", max_results: 4 });

    expect(sent[0].headers.get("Authorization")).toBe("Bearer kimi-key");
    expect(JSON.parse(sent[0].body)).toEqual({ text_query: "kimi k2", limit: 4 });
    expect(r.details.results).toEqual([
      { title: "Kimi K2", url: "https://example.com/k2", snippet: "snip" },
      { title: "No snippet", url: "https://example.com/b", snippet: "body" },
    ]);
  });

  it("honours a configured regional base URL", async () => {
    writeConfig({ provider: "kimi" });
    process.env.KIMI_BASE_URL = "https://api.moonshot.cn";
    try {
      const sent = stubJson((u) => u === "https://api.moonshot.cn/v1/tools/search", {
        search_results: [],
      });
      const { captured } = await registerAndCapture();
      await search(captured, { query: "x" });
      expect(sent).toHaveLength(1);
      expect(sent[0].url).toBe("https://api.moonshot.cn/v1/tools/search");
    } finally {
      delete process.env.KIMI_BASE_URL;
    }
  });

  it("caps limit at the tool's max_results ceiling of 10", async () => {
    writeConfig({ provider: "kimi" });
    const sent = stubJson(() => true, { search_results: [] });
    const { captured } = await registerAndCapture();
    await search(captured, { query: "x", max_results: 20 });
    expect(JSON.parse(sent[0].body).limit).toBe(10);
  });

  it("clamps limit to the API's ceiling of 20 when called directly", async () => {
    const sent = stubJson(() => true, { search_results: [] });
    await KIMI_PROVIDER_META.search.run(
      "x",
      createSearchCallContext({
        maxResults: 60,
        creds: { apiKey: "kimi-key", baseUrl: "https://api.moonshot.ai" },
        runtime: {},
      }),
    );
    expect(JSON.parse(sent[0].body).limit).toBe(20);
  });

  it("fetches a page's Markdown and its title", async () => {
    writeConfig({ provider: "kimi" });
    const sent = stubJson((u) => u === "https://api.moonshot.ai/v1/tools/fetch", {
      url: "https://example.com/a",
      markdown: "# Title\n\nbody",
      title: "Title",
    });

    const { captured } = await registerAndCapture();
    const r = await fetchPage(captured, { url: "https://example.com/a" });

    expect(JSON.parse(sent[0].body)).toEqual({ url: "https://example.com/a" });
    expect(r.content[0]).toMatchObject({ text: expect.stringContaining("# Title") });
  });

  it("reports an empty page body instead of a blank result", async () => {
    writeConfig({ provider: "kimi" });
    stubJson(() => true, { url: "https://example.com/a", markdown: "", title: "Title" });
    const { captured } = await registerAndCapture();
    await expect(fetchPage(captured, { url: "https://example.com/a" })).rejects.toThrow(
      "Kimi Fetch API error: no content returned for https://example.com/a",
    );
  });
});

describe("zai", () => {
  it("posts search_query and count, mapping link to url", async () => {
    writeConfig({ provider: "zai" });
    const sent = stubJson((u) => u === "https://api.z.ai/api/paas/v4/web_search", {
      search_result: [
        { title: "智谱", link: "https://example.com/z", content: "正文摘要", media: "x" },
      ],
    });

    const { captured } = await registerAndCapture();
    const r = await search(captured, { query: "智谱", max_results: 5 });

    expect(sent[0].headers.get("Authorization")).toBe("Bearer zai-key");
    expect(JSON.parse(sent[0].body)).toEqual({ search_query: "智谱", count: 5 });
    expect(r.details.results).toEqual([
      { title: "智谱", url: "https://example.com/z", snippet: "正文摘要" },
    ]);
  });

  it("honours the mainland base URL when it is configured", async () => {
    writeConfig({ provider: "zai" });
    process.env.ZAI_BASE_URL = "https://open.bigmodel.cn";
    const sent = stubJson((u) => u === "https://open.bigmodel.cn/api/paas/v4/web_search", {
      search_result: [],
    });
    const { captured } = await registerAndCapture();
    await search(captured, { query: "x" });
    expect(sent).toHaveLength(1);
  });

  it("wraps non-2xx as 'Z.AI Search API error (status)'", async () => {
    writeConfig({ provider: "zai" });
    stubJson(() => true, { error: "boom" }, 401);
    const { captured } = await registerAndCapture();
    await expect(search(captured, { query: "x" })).rejects.toThrow("Z.AI Search API error (401)");
  });

  it("reads a page through the Reader and returns its Markdown", async () => {
    writeConfig({ provider: "zai" });
    const sent = stubJson((u) => u === "https://api.z.ai/api/paas/v4/reader", {
      reader_result: { title: "页面", content: "# 页面\n\n正文" },
    });

    const { captured } = await registerAndCapture();
    const r = await fetchPage(captured, { url: "https://example.com/a" });

    expect(JSON.parse(sent[0].body)).toEqual({
      url: "https://example.com/a",
      return_format: "markdown",
    });
    expect(r.content[0]).toMatchObject({ text: expect.stringContaining("正文") });
  });

  it("reports an empty reader_result instead of a blank page", async () => {
    writeConfig({ provider: "zai" });
    stubJson(() => true, { reader_result: { title: "页面", content: "" } });
    const { captured } = await registerAndCapture();
    await expect(fetchPage(captured, { url: "https://example.com/a" })).rejects.toThrow(
      "Z.AI Fetch API error: no content returned for https://example.com/a",
    );
  });
});

describe("baidu", () => {
  it("posts the query as a one-turn message and maps references", async () => {
    writeConfig({ provider: "baidu" });
    const sent = stubJson((u) => u === "https://qianfan.baidubce.com/v2/ai_search/web_search", {
      references: [
        {
          title: "北京景点",
          url: "https://example.com/bj",
          snippet: "摘要",
          content: "2000字正文片段",
        },
      ],
    });

    const { captured } = await registerAndCapture();
    const r = await search(captured, { query: "北京有哪些景区", max_results: 7 });

    expect(sent[0].headers.get("Authorization")).toBe("Bearer baidu-key");
    expect(JSON.parse(sent[0].body)).toEqual({
      messages: [{ role: "user", content: "北京有哪些景区" }],
      search_source: "baidu_search_v2",
      resource_type_filter: [{ type: "web", top_k: 7 }],
    });
    expect(r.details.results).toEqual([
      { title: "北京景点", url: "https://example.com/bj", snippet: "摘要" },
    ]);
  });

  it("wraps non-2xx as 'Baidu Search API error (status)'", async () => {
    writeConfig({ provider: "baidu" });
    stubJson(() => true, { error: "boom" }, 500);
    const { captured } = await registerAndCapture();
    await expect(search(captured, { query: "x" })).rejects.toThrow("Baidu Search API error (500)");
  });
});

describe("doubao", () => {
  it("posts PascalCase fields and maps Summary over Snippet", async () => {
    writeConfig({ provider: "doubao" });
    const sent = stubJson((u) => u === "https://open.feedcoopapi.com/search_api/web_search", {
      ResponseMetadata: { RequestId: "r" },
      Result: {
        ResultCount: 2,
        WebResults: [
          {
            Title: "颐和园",
            Url: "https://example.com/yhy",
            Snippet: "短片段",
            Summary: "相关摘要",
          },
          { Title: "只有片段", Url: "https://example.com/b", Snippet: "短片段" },
        ],
      },
    });

    const { captured } = await registerAndCapture();
    const r = await search(captured, { query: "颐和园", max_results: 2 });

    expect(sent[0].headers.get("Authorization")).toBe("Bearer doubao-key");
    expect(JSON.parse(sent[0].body)).toEqual({ Query: "颐和园", SearchType: "web", Count: 2 });
    expect(r.details.results).toEqual([
      { title: "颐和园", url: "https://example.com/yhy", snippet: "相关摘要" },
      { title: "只有片段", url: "https://example.com/b", snippet: "短片段" },
    ]);
  });

  it("returns no results when the API answers with a null Result", async () => {
    writeConfig({ provider: "doubao" });
    stubJson(() => true, { ResponseMetadata: { RequestId: "r" }, Result: null });
    const { captured } = await registerAndCapture();
    const r = await search(captured, { query: "x" });
    expect(r.details).toEqual({ query: "x", backend: "doubao", resultCount: 0 });
  });

  it("wraps non-2xx as 'Doubao Search API error (status)'", async () => {
    writeConfig({ provider: "doubao" });
    stubJson(() => true, { error: "boom" }, 429);
    const { captured } = await registerAndCapture();
    await expect(search(captured, { query: "x" })).rejects.toThrow("Doubao Search API error (429)");
  });
});

describe("minimax", () => {
  it("posts query and count to the search endpoint and maps organic rows", async () => {
    writeConfig({ provider: "minimax" });
    const sent = stubJson((u) => u === "https://api.minimax.io/v1/coding_plan/search", {
      organic: [
        { title: "MiniMax", link: "https://example.com/mm", snippet: "摘要", date: "2026-01-01" },
      ],
    });

    const { captured } = await registerAndCapture();
    const r = await search(captured, { query: "minimax 搜索", max_results: 4 });

    expect(sent[0].headers.get("Authorization")).toBe("Bearer minimax-key");
    expect(JSON.parse(sent[0].body)).toEqual({ query: "minimax 搜索", count: 4 });
    expect(r.details.results).toEqual([
      { title: "MiniMax", url: "https://example.com/mm", snippet: "摘要" },
    ]);
  });

  it("trims the vendor's list to the caller's size", async () => {
    writeConfig({ provider: "minimax" });
    stubJson(() => true, {
      organic: [
        { title: "a", link: "https://example.com/a", snippet: "s" },
        { title: "b", link: "https://example.com/b", snippet: "s" },
      ],
    });
    const { captured } = await registerAndCapture();
    const r = await search(captured, { query: "x", max_results: 1 });
    expect(r.details.results).toEqual([{ title: "a", url: "https://example.com/a", snippet: "s" }]);
  });

  it("accepts the vendor's own key variable after the Token Plan one", async () => {
    writeConfig({ provider: "minimax" });
    delete process.env.MINIMAX_CODE_PLAN_KEY;
    process.env.MINIMAX_API_KEY = "vendor-key";
    const sent = stubJson(() => true, { organic: [] });
    const { captured } = await registerAndCapture();
    await search(captured, { query: "x" });
    expect(sent[0].headers.get("Authorization")).toBe("Bearer vendor-key");
  });

  it("honours the mainland base URL when it is configured", async () => {
    writeConfig({ provider: "minimax" });
    process.env.MINIMAX_BASE_URL = "https://api.minimaxi.com";
    const sent = stubJson((u) => u === "https://api.minimaxi.com/v1/coding_plan/search", {
      organic: [],
    });
    const { captured } = await registerAndCapture();
    await search(captured, { query: "x" });
    expect(sent).toHaveLength(1);
  });

  it("wraps non-2xx as 'MiniMax Search API error (status)'", async () => {
    writeConfig({ provider: "minimax" });
    stubJson(() => true, { error: "boom" }, 500);
    const { captured } = await registerAndCapture();
    await expect(search(captured, { query: "x" })).rejects.toThrow(
      "MiniMax Search API error (500)",
    );
  });
});
