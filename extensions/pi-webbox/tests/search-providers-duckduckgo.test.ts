/**
 * DuckDuckGo's keyless HTML search endpoint: the request shape, the parsing of
 * its result rows, and the default-provider path.
 */

import { describe, expect, it } from "vitest";

import type { SearchDetails } from "#src/tools/web-search.ts";

import { writeConfig } from "./support/config.ts";
import { type Sent, useProviderServer } from "./support/msw.ts";
import { createMockCtx } from "./support/pi.ts";
import { registerAndCapture } from "./support/register.ts";

const { stub: stubOn } = useProviderServer();

function stubHtml(match: (url: string) => boolean, html: string, status = 200): Sent[] {
  return stubOn(
    match,
    () =>
      new Response(html, {
        status,
        headers: { "Content-Type": "text/html" },
      }),
  );
}

function stubDdgHtml(html: string, status = 200): Sent[] {
  return stubHtml((url) => url.includes("html.duckduckgo.com"), html, status);
}

async function executeSearch(query: string, maxResults?: number) {
  const { captured } = await registerAndCapture();
  const args = maxResults === undefined ? { query } : { query, max_results: maxResults };
  return captured.tools
    .get("web_search")
    ?.execute?.("tc", args, undefined, undefined, createMockCtx());
}

async function searchDetails(query: string, maxResults?: number): Promise<SearchDetails> {
  const r = await executeSearch(query, maxResults);
  return r!.details as SearchDetails;
}

const RESULTS_HTML = `
<div class="result results_links">
  <h2 class="result__title">
    <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs%3Fa%3D1%26b%3D2&amp;rut=abc">Example &amp; Docs</a>
  </h2>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs">A <b>bold</b> snippet &amp; more</a>
</div>
<div class="result results_links">
  <h2 class="result__title"><a class="result__a" href="https://direct.example/path">Direct</a></h2>
  <div class="result__snippet">Second &#x27;one&#x27;</div>
</div>
<div class="result results_links">
  <h2 class="result__title"><a class="result__a" href="https://third.example/">Third</a></h2>
  <a class="result__snippet">Third snippet</a>
</div>
<div class="result results_links">
  <h2 class="result__title"><a class="result__a" href="https://nosnippet.example/">No snippet</a></h2>
</div>
<div class="result result--ad">
  <h2 class="result__title"><a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=sponsor">Ad</a></h2>
  <a class="result__snippet">Sponsored</a>
</div>
`;

describe("web_search.execute — duckduckgo", () => {
  it("posts the query and parses titles, redirects and snippets", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    const sent = stubDdgHtml(RESULTS_HTML);

    const details = await searchDetails("hello world");

    expect(sent[0].url).toBe("https://html.duckduckgo.com/html/");
    expect(new URLSearchParams(sent[0].body).get("q")).toBe("hello world");
    expect(sent[0].headers.get("content-type")).toContain("application/x-www-form-urlencoded");
    expect(details.backend).toBe("duckduckgo");
    expect(details.results).toEqual([
      {
        title: "Example & Docs",
        url: "https://example.com/docs?a=1&b=2",
        snippet: "A bold snippet & more",
      },
      { title: "Direct", url: "https://direct.example/path", snippet: "Second 'one'" },
      { title: "Third", url: "https://third.example/", snippet: "Third snippet" },
      { title: "No snippet", url: "https://nosnippet.example/", snippet: "" },
    ]);
  });

  it("keeps at most max_results rows", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(RESULTS_HTML);
    expect((await searchDetails("x", 2)).results).toHaveLength(2);
  });

  it("is the default search provider when none is configured", async () => {
    const sent = stubDdgHtml(RESULTS_HTML);
    const details = await searchDetails("x");
    expect(details.backend).toBe("duckduckgo");
    expect(sent[0].url).toBe("https://html.duckduckgo.com/html/");
  });

  it("keeps a normal result whose URL contains y.js", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(
      `<div class="result"><h2 class="result__title"><a class="result__a" href="https://example.com/js/jquery.js">jQuery</a></h2><a class="result__snippet">ok</a></div>`,
    );

    expect((await searchDetails("x")).results).toEqual([
      { title: "jQuery", url: "https://example.com/js/jquery.js", snippet: "ok" },
    ]);
  });

  it("skips malformed, missing-target and non-http result links without unwrapping lookalike hosts", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(`
<div class="result"><h2 class="result__title"><a class="result__a" href="#">Hash</a></h2></div>
<div class="result"><h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/">Missing target</a></h2></div>
<div class="result"><h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=javascript%3Aalert(1)">Script</a></h2></div>
<div class="result"><h2 class="result__title"><a class="result__a" href="https://evilduckduckgo.com/l/?uddg=https%3A%2F%2Fphish.example%2F">Lookalike</a></h2></div>
<div class="result"><h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgood.example%2F">Good</a></h2></div>
`);

    expect((await searchDetails("x")).results).toEqual([
      {
        title: "Lookalike",
        url: "https://evilduckduckgo.com/l/?uddg=https%3A%2F%2Fphish.example%2F",
        snippet: "",
      },
      { title: "Good", url: "https://good.example/", snippet: "" },
    ]);
  });

  it("filters ad-class blocks, y.js links, and redirects to y.js", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(`
<div class="result result--ad"><h2 class="result__title"><a class="result__a" href="https://ad-class.example/">Ad class</a></h2></div>
<div class="result"><h2 class="result__title"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad URL</a></h2></div>
<div class="result"><h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fduckduckgo.com%2Fy.js%3Fad%3D2">Ad redirect</a></h2></div>
<div class="result"><h2 class="result__title"><a class="result__a" href="https://kept.example/">Kept</a></h2></div>
`);

    expect((await searchDetails("x")).results).toEqual([
      { title: "Kept", url: "https://kept.example/", snippet: "" },
    ]);
  });

  it("does not treat a query word echoed on a no-results page as a challenge", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(
      `<html><body><div class="no-results">No results found for captcha</div></body></html>`,
    );

    const r = await executeSearch("captcha");
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("No results found") });
  });

  it("does not treat a marker word inside a result as a challenge", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(
      `<div class="result"><h2 class="result__title"><a class="result__a" href="https://example.com/captcha">captcha</a></h2><a class="result__snippet">captcha help</a></div>`,
    );

    expect((await searchDetails("captcha")).results).toHaveLength(1);
  });

  it("throws when a 200 response is a bot challenge page", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(
      `<html><body><form id="challenge-form"></form> ... anomalyDetectionBlock ...</body></html>`,
    );

    await expect(executeSearch("x")).rejects.toThrow(/challenge page.*matched/);
  });

  it("recognizes the anomaly modal challenge page", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(
      `<html><body><div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div><script src="/anomaly.js?sv=html&amp;cc=botnet"></script></body></html>`,
    );

    await expect(executeSearch("x")).rejects.toThrow(/challenge page.*matched "anomaly-modal"/);
  });

  it("does not treat challenge words inside scripts as a challenge on a no-results page", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(
      `<html><body><div class="no-results">No results found</div><script>const captcha = "captcha";</script></body></html>`,
    );

    const r = await executeSearch("x");
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("No results found") });
  });

  it("sends configured api headers", async () => {
    writeConfig({
      provider: { search: "duckduckgo" },
      headers: { duckduckgo: { api: { "X-Test": "yes" } } },
    });
    const sent = stubDdgHtml(RESULTS_HTML);

    await executeSearch("x");

    expect(sent[0].headers.get("x-test")).toBe("yes");
  });

  it("returns no-results envelope when the page has no result rows", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml(`<html><body><div class="no-results">No results found</div></body></html>`);

    const r = await executeSearch("x");
    expect(r?.content[0]).toMatchObject({ text: expect.stringContaining("No results found") });
  });

  it("throws on an unrecognized 200 HTML response", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml("<html><body>gateway error</body></html>");

    await expect(executeSearch("x")).rejects.toThrow(/unexpected HTML response/);
  });

  it("wraps non-2xx as 'DuckDuckGo Search API error (status)'", async () => {
    writeConfig({ provider: { search: "duckduckgo" } });
    stubDdgHtml("rate limit", 429);

    await expect(executeSearch("x")).rejects.toThrow("DuckDuckGo Search API error (429)");
  });
});
