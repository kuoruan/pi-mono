/**
 * The response-reading tail shared by the hosted adapters.
 *
 * Three things are worth pinning here, and each is a promise a caller relies
 * on: a non-JSON body is reported with the provider and the status, the body is
 * not echoed back, and a read failure keeps its own identity. The happy paths
 * are covered by every adapter test that parses a real response.
 */

import { describe, expect, it } from "vitest";

import { parseJsonBody } from "#src/support/http.ts";

const LABEL = "Acme";
const KIND = "Search";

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
