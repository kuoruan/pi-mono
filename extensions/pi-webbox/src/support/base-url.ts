export function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * Whether a value is an http(s) URL: the only schemes an adapter built on
 * `fetch` can talk to.
 *
 * @param url - The value to check.
 * @returns True when it parses and uses http or https.
 */
export function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
