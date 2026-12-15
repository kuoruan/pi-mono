/**
 * The pieces every adapter shares: the response-reading tail, and the redirect
 * loop a configured header turns on. The tail must report a non-JSON body with
 * the provider and the status, must not echo the body back, and must let a read
 * failure keep its own identity. Every adapter test that parses a real response
 * covers the happy path.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { apiError, capErrorBody, createVendorRequest, parseJsonBody } from "#src/support/http.ts";

const LABEL = "Acme";
const KIND = "Search";

describe("apiError", () => {
  it("carries the body when it is short enough to read", async () => {
    const res = new Response('{"error":"Invalid request: DNS resolution failed"}', {
      status: 400,
    });

    const error = await apiError(LABEL, KIND, res);
    expect(error.message).toBe(
      'Acme Search API error (400): {"error":"Invalid request: DNS resolution failed"}',
    );
    expect(error).toMatchObject({ category: "http-error", status: 400 });
  });

  it("carries only the first 300 characters of a longer body", async () => {
    const body = `${"x".repeat(300)}TAIL-MARKER`;
    const res = new Response(body, { status: 500 });

    const error = await apiError(LABEL, KIND, res);
    expect(error.message).toBe(`Acme Search API error (500): ${"x".repeat(300)}…`);
    expect(error).toMatchObject({ category: "retryable-http", status: 500 });
  });
});

describe("capErrorBody", () => {
  it("leaves a body at the cap untouched", () => {
    expect(capErrorBody("x".repeat(300))).toBe("x".repeat(300));
  });

  it("replaces the rest with an ellipsis one character past the cap", () => {
    expect(capErrorBody("x".repeat(301))).toBe(`${"x".repeat(300)}…`);
  });
});

describe("parseJsonBody", () => {
  it("names the provider, the operation and the status when the body is not JSON", async () => {
    const res = new Response("<html>blocked by proxy</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });

    await expect(parseJsonBody(res, LABEL, KIND)).rejects.toThrow(
      "Acme Search API error (200): response was not valid JSON",
    );
  });

  it("does not echo the body it could not parse", async () => {
    const res = new Response("key=sk-live-abc <html>oops</html>", { status: 502 });

    const error = await parseJsonBody(res, LABEL, KIND).catch((e: Error) => e);

    expect((error as Error).message).not.toContain("sk-live-abc");
  });

  it("passes a transport failure through unchanged", async () => {
    const abort = new DOMException("This operation was aborted", "AbortError");
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(abort);
        },
      }),
      { status: 200 },
    );

    await expect(parseJsonBody(response, LABEL, KIND)).rejects.toBe(abort);
  });
});

/** One request the stubbed `fetch` received, as the loop built it. */
interface StubCall {
  url: string;
  method: string | undefined;
  body: RequestInit["body"];
  headers: Headers;
}

/**
 * Replaces `fetch` with a queue of replies and records what it was asked for.
 *
 * @param replies - One reply per expected request.
 * @returns The recorded calls.
 */
function stubFetch(replies: Array<(url: string) => Response>): StubCall[] {
  const calls: StubCall[] = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      method: init.method,
      body: init.body,
      headers: new Headers(init.headers),
    });
    const reply = replies.shift();
    if (!reply) throw new Error("no reply queued");
    return Promise.resolve(reply(url));
  });
  return calls;
}

/**
 * A reply that redirects, with no body to release.
 *
 * @param status - The redirect status to answer with.
 * @param location - Where it points.
 * @returns The queued reply.
 */
const redirect =
  (status: number, location: string) =>
  (_url: string): Response =>
    new Response(null, { status, headers: { location } });

describe("createVendorRequest", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is `fetch` itself when no header is configured", () => {
    expect(createVendorRequest({})).toBe(globalThis.fetch);
    expect(createVendorRequest(undefined)).toBe(globalThis.fetch);
  });

  it("adds the configured header to the request it sends", async () => {
    const calls = stubFetch([() => new Response("{}", { status: 200 })]);
    const request = createVendorRequest({ "X-Integration": "acme" });

    await request("https://api.test/v1", { method: "GET" });

    expect(calls[0]?.headers.get("x-integration")).toBe("acme");
  });

  it("replays the body and the method on a 307", async () => {
    const calls = stubFetch([redirect(307, "/moved"), () => new Response("{}", { status: 200 })]);

    await createVendorRequest({ "X-Integration": "acme" })("https://api.test/v1", {
      method: "POST",
      body: '{"q":"x"}',
    });

    expect(calls[1]?.url).toBe("https://api.test/moved");
    expect(calls[1]?.method).toBe("POST");
    expect(calls[1]?.body).toBe('{"q":"x"}');
  });

  it("turns a redirected POST into a GET on a 301, a 302 and a 303", async () => {
    for (const status of [301, 302, 303]) {
      const calls = stubFetch([
        redirect(status, "/moved"),
        () => new Response("{}", { status: 200 }),
      ]);

      await createVendorRequest({ "X-Integration": "acme" })("https://api.test/v1", {
        method: "POST",
        body: '{"q":"x"}',
      });

      expect(calls[1]?.method).toBe("GET");
      expect(calls[1]?.body).toBeUndefined();
      vi.unstubAllGlobals();
    }
  });

  it("hands back a redirect it cannot follow instead of guessing", async () => {
    stubFetch([() => new Response(null, { status: 302 })]);

    const response = await createVendorRequest({ "X-Integration": "acme" })(
      "https://api.test/v1",
      {},
    );

    expect(response.status).toBe(302);
  });

  it("refuses a redirect away from http(s)", async () => {
    stubFetch([redirect(302, "file:///etc/passwd")]);

    await expect(
      createVendorRequest({ "X-Integration": "acme" })("https://api.test/v1", {}),
    ).rejects.toThrow("Refusing to follow a redirect to file: from https://api.test/v1");
  });

  it("stops after five redirects, naming the endpoint", async () => {
    const calls = stubFetch(Array.from({ length: 6 }, () => redirect(302, "/again")));

    await expect(
      createVendorRequest({ "X-Integration": "acme" })("https://api.test/v1", {}),
    ).rejects.toThrow("Too many redirects (more than 5) fetching https://api.test/v1");
    expect(calls).toHaveLength(6);
  });
});
