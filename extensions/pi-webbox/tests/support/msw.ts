/**
 * Msw handlers for the provider adapters.
 *
 * Adapters call `globalThis.fetch`, which msw intercepts; the page fetcher runs
 * on its own dispatcher, so it is stubbed through `./transport.ts` instead.
 */

import { http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll } from "vitest";

/** One provider request, as msw saw it. */
export interface Sent {
  url: string;
  headers: Headers;
  body: string;
}

/** The one member of msw's `setupServer` this helper needs. */
export interface HandlerHost {
  use(...handlers: ReturnType<typeof http.all>[]): void;
}

/**
 * Parses the JSON body a recorded provider request sent.
 *
 * @param sent - The recorded request.
 * @returns Its parsed body, or an empty object.
 */
export function bodyOf(sent: Sent | undefined): Record<string, unknown> {
  return JSON.parse(sent?.body ?? "{}");
}

/** The ways a suite stubs a provider on its server. */
export interface ProviderServer {
  stub: (match: (url: string) => boolean, reply: () => Response) => Sent[];
  /** Stubs a JSON reply, recording requests like `stub`. */
  stubJson: (match: (url: string) => boolean, json: unknown, status?: number) => Sent[];
}

/**
 * The msw server a provider suite runs on, with the lifecycle every such suite
 * shares: any request no stub answered is an error, handlers are dropped after
 * each test, and the server closes when the file ends.
 *
 * Must be called at a suite's module scope: msw's interception is global, so
 * one server per file is the point.
 *
 * @returns The provider stub bound to that server.
 */
export function useProviderServer(): ProviderServer {
  const server = setupServer();
  beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
  afterEach(() => server.resetHandlers());
  afterAll(() => server.close());
  return {
    stub: (match, reply) => stubProviderOn(server, match, reply),
    stubJson: (match, json, status = 200) =>
      stubProviderOn(
        server,
        match,
        () =>
          new Response(JSON.stringify(json), {
            status,
            headers: { "Content-Type": "application/json" },
          }),
      ),
  };
}

/**
 * Answers every request whose URL satisfies `match`, recording what was sent so
 * a test can assert the credential, the query string or the body.
 *
 * @param server - The suite's msw server.
 * @param match - URL predicate.
 * @param reply - The response to hand back.
 * @returns The requests recorded so far, appended to as they arrive.
 */
function stubProviderOn(
  server: HandlerHost,
  match: (url: string) => boolean,
  reply: () => Response,
): Sent[] {
  const sent: Sent[] = [];
  server.use(
    http.all(
      ({ request }) => match(request.url),
      async ({ request }) => {
        sent.push({ url: request.url, headers: request.headers, body: await request.text() });
        return reply();
      },
    ),
  );
  return sent;
}
