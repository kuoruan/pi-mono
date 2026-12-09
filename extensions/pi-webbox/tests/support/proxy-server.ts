/**
 * A minimal proxy stand-in for the tests: it answers absolute-form requests (what
 * undici's `ProxyAgent` sends for an `http://` target) without forwarding them,
 * and records them, so a test can tell "went through the proxy" from "went
 * direct".
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface TestProxy {
  /** The proxy URL to configure. */
  url: string;
  /** One entry per request the proxy saw: `METHOD url`. */
  seen: string[];
  /** Stops the proxy and drops its connections. */
  close: () => Promise<void>;
}

/**
 * Starts the proxy on an ephemeral loopback port.
 *
 * Every request is answered here: the tests check routing, and forwarding would
 * only add a second server to keep alive.
 *
 * @returns Its URL, the requests it records, and how to stop it.
 */
export async function startTestProxy(): Promise<TestProxy> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(`${req.method ?? "GET"} ${req.url ?? ""}`);
    const json = req.headers.accept?.includes("application/json") ?? false;
    if (json) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ proxied: true, url: req.url }));
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(
      `<html><head><title>Proxied</title></head><body><p>through the proxy</p><p>${req.url}</p></body></html>`,
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
