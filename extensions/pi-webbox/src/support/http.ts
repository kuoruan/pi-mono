/**
 * The failure policy every adapter shares: the non-2xx framing and the
 * empty-body message. Vendor-specific status hints stay in the adapters
 * (SearXNG and Ollama keep their own builders).
 */
export type ApiKind = "Search" | "Fetch";

export async function apiError(label: string, kind: ApiKind, res: Response): Promise<Error> {
  const body = await res.text();
  return new Error(`${label} ${kind} API error (${res.status}): ${body}`);
}

export function emptyContentError(label: string, url: string): Error {
  return new Error(`${label} Fetch API error: no content returned for ${url}`);
}

// Parses a response body, naming the provider and status when the body is not
// JSON (a proxy's HTML error page, an empty 200) and never echoing that body.
// Read errors pass through untouched.
export async function parseJsonBody<T>(res: Response, label: string, kind: ApiKind): Promise<T> {
  const body = await res.text();
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error(`${label} ${kind} API error (${res.status}): response was not valid JSON`);
  }
}

// The tail the hosted adapters share: fail on a non-2xx status, then parse.
export async function readApiJson<T>(res: Response, label: string, kind: ApiKind): Promise<T> {
  if (!res.ok) throw await apiError(label, kind, res);
  return parseJsonBody<T>(res, label, kind);
}
