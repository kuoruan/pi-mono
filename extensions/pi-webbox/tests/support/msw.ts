/**
 * Msw handlers for the provider adapters.
 *
 * Adapters call `globalThis.fetch`, which msw intercepts; the page fetcher runs
 * on its own dispatcher, so it is stubbed through `./transport.ts` instead.
 */

import { http } from "msw";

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
 * Answers every request whose URL satisfies `match`, recording what was sent so
 * a test can assert the credential, the query string or the body.
 *
 * @param server - The suite's msw server.
 * @param match - URL predicate.
 * @param reply - The response to hand back.
 * @returns The requests recorded so far, appended to as they arrive.
 */
export function stubProviderOn(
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
