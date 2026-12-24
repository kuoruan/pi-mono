/**
 * The pieces every adapter shares: the response-reading tail, and the redirect
 * loop every vendor request runs through. The tail must report a non-JSON body
 * with the provider and the status, must not echo the body back, and must let a
 * read failure keep its own identity. Every adapter test that parses a real
 * response covers the happy path.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  apiError,
  capErrorBody,
  createVendorRequest,
  parseJsonBody,
  readApiJson,
  readErrorText,
  readResponseText,
  readTextPrefix,
} from "#src/support/http.ts";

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

describe("readTextPrefix", () => {
  it("decodes a split UTF-8 sequence at the limit and cancels the rest", async () => {
    const bytes = new TextEncoder().encode("éextra");
    let cancelled = false;
    const res = new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(bytes.slice(0, 1));
          stream.enqueue(bytes.slice(1));
        },
        cancel() {
          cancelled = true;
        },
      }),
    );

    const prefix = await readTextPrefix(res, 2);

    expect(prefix).toEqual({ text: "é", exceeded: true });
    expect(cancelled).toBe(true);
    expect(res.body?.locked).toBe(false);
  });

  it("returns the whole body when it fits exactly without exceeding", async () => {
    const res = new Response("abc");

    await expect(readTextPrefix(res, 3)).resolves.toEqual({ text: "abc", exceeded: false });
    expect(res.body?.locked).toBe(false);
  });

  it("propagates read errors and releases the reader lock", async () => {
    const failure = new Error("stream failed");
    const res = new Response(
      new ReadableStream({
        start(stream) {
          stream.error(failure);
        },
      }),
    );

    await expect(readTextPrefix(res, 10)).rejects.toBe(failure);
    expect(res.body?.locked).toBe(false);
  });
});

describe("readErrorText", () => {
  it("stops waiting for a stalled body when its signal aborts", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const res = new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      { status: 500 },
    );

    const pending = readErrorText(res, controller.signal);
    controller.abort();

    await expect(pending).resolves.toBe("");
    expect(cancelled).toBe(true);
  });

  it("returns immediately without reading when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    // A body that never settles: only an immediate return can resolve this test.
    const res = new Response(new ReadableStream({ start() {} }), { status: 500 });

    await expect(readErrorText(res, controller.signal)).resolves.toBe("");
  });
});

describe("abort handling for body reads", () => {
  it("rejects readResponseText when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const res = new Response(new ReadableStream({ start() {} }), { status: 200 });

    await expect(readResponseText(res, LABEL, KIND, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("rejects readResponseText instead of returning a partial body on abort", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const res = new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode('{"partial":'));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { status: 200 },
    );

    const pending = readResponseText(res, LABEL, KIND, controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toBe(true);
  });

  it("rejects apiError on abort instead of reporting the HTTP status", async () => {
    const controller = new AbortController();
    controller.abort();
    const res = new Response("upstream failed", { status: 500 });

    await expect(apiError(LABEL, KIND, res, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("rejects apiError when abort lands while reading the error body", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const res = new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode("upstream failed"));
        },
        cancel() {
          cancelled = true;
        },
      }),
      { status: 500 },
    );

    const pending = apiError(LABEL, KIND, res, { signal: controller.signal });
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancelled).toBe(true);
  });

  it("rejects readApiJson on abort instead of parsing the success body", async () => {
    const controller = new AbortController();
    controller.abort();
    const res = new Response('{"ok":true}', { status: 200 });

    await expect(readApiJson(res, LABEL, KIND, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("rejects readApiJson when abort lands mid-body instead of returning partial JSON", async () => {
    const controller = new AbortController();
    const res = new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode('{"ok":true}'));
        },
      }),
      { status: 200 },
    );

    const pending = readApiJson(res, LABEL, KIND, controller.signal);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects readApiJson on abort before reporting a non-2xx status", async () => {
    const controller = new AbortController();
    controller.abort();
    const res = new Response("upstream failed", { status: 500 });

    await expect(readApiJson(res, LABEL, KIND, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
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

  it("rejects a response body over the vendor size ceiling", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x20);
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 10) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const res = new Response(stream, { status: 200 });

    await expect(parseJsonBody(res, LABEL, KIND)).rejects.toThrow(
      "Acme Search API error (200): response exceeded 4MB",
    );
    expect(pulls).toBeLessThan(8);
  });

  it("rejects JSON null for search and fetch responses with provider context", async () => {
    const res = new Response("null", { status: 200 });
    await expect(parseJsonBody(res, LABEL, KIND)).rejects.toMatchObject({
      category: "provider-error",
      status: 200,
    });
  });

  it("returns null for an answer response body", async () => {
    const res = new Response("null", { status: 200 });
    await expect(parseJsonBody<Record<string, unknown>>(res, LABEL, "Answer")).resolves.toBeNull();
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

  it("still sends through the host `fetch` when no header is configured", async () => {
    const calls = stubFetch([() => new Response("{}", { status: 200 })]);
    const request = createVendorRequest({});

    await request("https://api.test/v1", { method: "GET" });

    expect(calls).toHaveLength(1);
    expect(typeof createVendorRequest(undefined)).toBe("function");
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

  it("strips configured and adapter credentials and the body on a cross-origin redirect", async () => {
    const calls = stubFetch([
      redirect(307, "https://other.test/moved"),
      () => new Response("{}", { status: 200 }),
    ]);

    await createVendorRequest({ "X-Integration": "acme" })("https://api.test/v1", {
      method: "POST",
      headers: {
        Authorization: "Bearer secret",
        "x-api-key": "secret",
        "Content-Type": "application/json",
      },
      body: '{"q":"x"}',
    });

    expect(calls[1]?.url).toBe("https://other.test/moved");
    expect(calls[1]?.method).toBe("GET");
    expect(calls[1]?.body).toBeUndefined();
    expect(calls[1]?.headers.get("x-integration")).toBeNull();
    expect(calls[1]?.headers.get("authorization")).toBeNull();
    expect(calls[1]?.headers.get("x-api-key")).toBeNull();
    expect(calls[1]?.headers.get("content-type")).toBe("application/json");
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

  it("refuses a cross-origin redirect to a private address without requesting it", async () => {
    const calls = stubFetch([redirect(302, "http://169.254.169.254/latest/meta-data")]);

    await expect(
      createVendorRequest({ "X-Integration": "acme" })("https://api.test/v1", {}),
    ).rejects.toThrow(/Refusing to fetch non-public address/);
    expect(calls).toHaveLength(1);
  });

  it("keeps same-origin redirects for a self-hosted provider on localhost", async () => {
    const calls = stubFetch([redirect(302, "/moved"), () => new Response("{}", { status: 200 })]);

    await createVendorRequest({ "X-Integration": "acme" })("http://localhost:8080/v1", {});

    expect(calls[1]?.url).toBe("http://localhost:8080/moved");
  });

  it("stops after five redirects, naming the endpoint", async () => {
    const calls = stubFetch(Array.from({ length: 6 }, () => redirect(302, "/again")));

    await expect(
      createVendorRequest({ "X-Integration": "acme" })("https://api.test/v1", {}),
    ).rejects.toThrow("Too many redirects (more than 5) fetching https://api.test/v1");
    expect(calls).toHaveLength(6);
  });
});
