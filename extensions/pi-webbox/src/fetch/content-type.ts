/**
 * The one verdict on a response's `content-type`: whether the body may be read
 * at all, and whether it is HTML that a `text` or `markdown` format must
 * convert.
 *
 * The page fetcher is the only caller, and its decisions read this one
 * result — the gate before a body is read and the dispatch after. A single
 * classifier is what keeps them from disagreeing: a body accepted as text must
 * not then be handed back as raw markup.
 *
 * The verdict is drawn from the bare media type — lowercased, parameters after
 * `;` dropped — because that is the part the rules are about: `TEXT/HTML;
 * charset=UTF-8` is the same document as `text/html`. An absent header counts as
 * text, since plenty of plain-text endpoints omit it.
 */

/** What a response's media type means to this tool. */
export type ContentKind = "html" | "text" | "pdf" | "unsupported";

/** The two types that are HTML documents. */
const HTML_MEDIA_TYPES = new Set(["text/html", "application/xhtml+xml"]);

const PDF_MEDIA_TYPE = "application/pdf";

/**
 * A `text/html` variant carries HTML too: a few servers still send
 * `text/html-sandboxed`, whose body is the same document.
 */
const HTML_VARIANT_PREFIX = "text/html-";

/**
 * Application subtypes that carry text. `text/*` is allowed wholesale; this set
 * covers the structured-document types pages and APIs actually serve, plus the
 * `+json` / `+xml` suffix families handled separately below. The HTML types are
 * not here: they are matched first, because they get converted rather than
 * passed through.
 */
const TEXTUAL_APPLICATION_SUBTYPES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/ecmascript",
  "application/x-www-form-urlencoded",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/graphql",
]);

/**
 * Classifies a response's `content-type` header.
 *
 * @param contentType - The raw header value, or `""` when the response has none.
 * @returns `html` when the body needs conversion, `text` when it can be passed
 *   through as received, `pdf` for PDF documents, and `unsupported` when it
 *   must be refused.
 */
export function classify(contentType: string): ContentKind {
  const type = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (!type) return "text";
  if (HTML_MEDIA_TYPES.has(type) || type.startsWith(HTML_VARIANT_PREFIX)) return "html";
  if (type === PDF_MEDIA_TYPE) return "pdf";
  if (type.startsWith("text/")) return "text";
  if (type.endsWith("+json") || type.endsWith("+xml")) return "text";
  return TEXTUAL_APPLICATION_SUBTYPES.has(type) ? "text" : "unsupported";
}
