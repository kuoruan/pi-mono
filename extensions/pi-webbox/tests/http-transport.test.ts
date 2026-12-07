/**
 * Tests the request layer against a real HTTP server on loopback: the point of
 * this module is the socket that gets opened, so nothing here is mocked. The
 * guard is what keeps loopback out of `web_fetch`; these tests exercise the
 * transport directly, below it.
 */

import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pinnedLookup, requestTransport } from "#src/fetch/transport.ts";

let server: Server;
let base: string;
let port: number;
const seen: Array<{ url: string; host: string; ua: string }> = [];
/** URLs whose server-side response was closed by the peer. */
const closedByPeer: string[] = [];

/**
 * Waits for `predicate` to hold, polling briefly.
 *
 * @param predicate - The condition to wait for.
 * @returns Whether it held before the deadline.
 */
async function eventually(predicate: () => boolean): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return predicate();
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    seen.push({
      url: req.url ?? "",
      host: String(req.headers.host),
      ua: String(req.headers["user-agent"]),
    });
    res.on("close", () => {
      closedByPeer.push(req.url ?? "");
    });
    if (req.url === "/hold") {
      // Headers and one chunk, then silence: the body never ends on its own.
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("first chunk");
      return;
    }
    if (req.url === "/empty") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/gzip" });
      res.end();
      return;
    }
    if (req.url === "/gzip") {
      res.writeHead(200, { "content-encoding": "gzip", "content-type": "text/plain" });
      res.end(gzipSync(Buffer.from("decompressed page")));
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`page ${req.url}`);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  port = (server.address() as AddressInfo).port;
  // A name the resolver would never find: only the pinned lookup can answer.
  base = `http://pinned.invalid:${port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});

describe("pinnedLookup", () => {
  it("answers with the validated addresses only", () => {
    const lookup = pinnedLookup(["93.184.216.34"]);
    const answers: unknown[] = [];
    lookup("anything.invalid", { all: true }, (_error, addresses) => {
      answers.push(addresses);
    });
    expect(answers).toEqual([[{ address: "93.184.216.34", family: 4 }]]);
  });

  it("supports the single-answer form", () => {
    const lookup = pinnedLookup(["93.184.216.34"]);
    const args: unknown[] = [];
    lookup("anything.invalid", {}, (...received: unknown[]) => {
      args.push(...received);
    });
    expect(args).toEqual([null, "93.184.216.34", 4]);
  });

  it("fails closed when there is nothing validated", () => {
    const lookup = pinnedLookup([]);
    // Destructured so TS keeps the declared `Error | null` instead of narrowing
    // `seenError` to `null` — it cannot see that the callback will have run.
    const [error] = [null] as [Error | null];
    let seenError: Error | null = error;
    lookup("anything.invalid", { all: true }, (received) => {
      seenError = received as Error | null;
    });
    expect(seenError?.message).toBe("No validated address for this request");
  });
});

describe("requestTransport", () => {
  it("connects to the validated address while keeping Host and headers", async () => {
    const { response: res, dispose } = await requestTransport(new URL(`${base}/page`), {
      headers: { "User-Agent": "pi-webbox-test/1.0", Accept: "text/html" },
      addresses: ["127.0.0.1"],
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("page /page");
    dispose();
    // `dispose` promises idempotency: a second call neither throws nor re-errors.
    expect(() => dispose()).not.toThrow();
    expect(seen.at(-1)).toEqual({
      url: "/page",
      host: `pinned.invalid:${port}`,
      ua: "pi-webbox-test/1.0",
    });
  });

  it("returns a redirect unresolved for the caller to validate", async () => {
    const { response: res, dispose } = await requestTransport(new URL(`${base}/redirect`), {
      headers: {},
      addresses: ["127.0.0.1"],
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/gzip");
    await res.body?.cancel();
    dispose();
  });

  it("decodes a compressed body", async () => {
    const { response: res, dispose } = await requestTransport(new URL(`${base}/gzip`), {
      headers: {},
      addresses: ["127.0.0.1"],
    });
    expect(await res.text()).toBe("decompressed page");
    dispose();
  });

  it("drops the connection of a body the caller never reads", async () => {
    const { response: res, dispose } = await requestTransport(new URL(`${base}/hold`), {
      headers: {},
      addresses: ["127.0.0.1"],
    });
    expect(res.status).toBe(200);

    // No read, no cancel: `dispose` alone must not leave the socket pinned by
    // an agent waiting for a body nobody is going to consume.
    dispose();

    await expect(eventually(() => closedByPeer.includes("/hold"))).resolves.toBe(true);
  });

  it("has no body for a 204", async () => {
    const { response: res, dispose } = await requestTransport(new URL(`${base}/empty`), {
      headers: {},
      addresses: ["127.0.0.1"],
    });
    expect(res.status).toBe(204);
    expect(res.body).toBeNull();
    dispose();
  });

  it("accepts an IP literal that the guard validated", async () => {
    const { response: res, dispose } = await requestTransport(
      new URL(`http://127.0.0.1:${port}/page`),
      {
        headers: {},
        addresses: ["127.0.0.1"],
      },
    );
    expect(await res.text()).toBe("page /page");
    dispose();
  });
});

describe("requestTransport — refuses what the guard did not clear", () => {
  it("refuses an empty address list", async () => {
    await expect(
      requestTransport(new URL("http://example.com/x"), { headers: {}, addresses: [] }),
    ).rejects.toThrow("No validated address for example.com");
  });

  it("refuses an IP literal that is not among the validated addresses", async () => {
    await expect(
      requestTransport(new URL(`http://127.0.0.1:${port}/page`), {
        headers: {},
        addresses: ["93.184.216.34"],
      }),
    ).rejects.toThrow("not a validated address");
  });

  it("refuses a bracketed IPv6 literal that is not the validated address", async () => {
    await expect(
      requestTransport(new URL("http://[::1]/x"), {
        headers: {},
        addresses: ["127.0.0.1"],
      }),
    ).rejects.toThrow("not a validated address");
  });

  it("surfaces a connection failure instead of hanging", async () => {
    await expect(
      requestTransport(new URL("http://refused.invalid:1/x"), {
        headers: {},
        addresses: ["127.0.0.1"], // nothing listens on port 1
      }),
    ).rejects.toThrow(/fetch failed|ECONNREFUSED/);
  });
});
