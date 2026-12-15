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
export type ContentKind = "html" | "text" | "pdf" | "binary" | "unsupported";

/** The single verdict a response's media type produces. */
export type ContentTypeVerdict =
  | { kind: "html" | "text" | "pdf" | "unsupported" }
  | { kind: "binary"; extension: string };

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
 * Known binary media types and the file extension used when saving them.
 * Types absent from this map are unsupported.
 */
const BINARY_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/tiff": ".tiff",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/ogg": ".ogg",
  "audio/webm": ".weba",
  "application/octet-stream": ".bin",
  "application/csv": ".csv",
  "application/rtf": ".rtf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.oasis.opendocument.text": ".odt",
  "application/vnd.oasis.opendocument.spreadsheet": ".ods",
  "application/vnd.oasis.opendocument.presentation": ".odp",
  "application/zip": ".zip",
  "application/gzip": ".gz",
  "application/x-gzip": ".gz",
  "application/x-tar": ".tar",
  "application/x-7z-compressed": ".7z",
  "application/x-rar-compressed": ".rar",
  "font/woff": ".woff",
  "font/woff2": ".woff2",
  "font/ttf": ".ttf",
  "font/otf": ".otf",
};

/**
 * Classifies a response's `content-type` header.
 *
 * @param contentType - The raw header value, or `""` when the response has none.
 * @returns `html` when the body needs conversion, `text` when it can be passed
 *   through as received, `pdf` for PDF documents, `binary` with its file
 *   extension for a known binary media type, and `unsupported` for anything else.
 */
export function classify(contentType: string): ContentTypeVerdict {
  const type = mediaTypeOf(contentType);
  if (!type) return { kind: "text" };
  if (HTML_MEDIA_TYPES.has(type) || type.startsWith(HTML_VARIANT_PREFIX)) return { kind: "html" };
  if (type === PDF_MEDIA_TYPE) return { kind: "pdf" };
  if (type.startsWith("text/")) return { kind: "text" };
  if (type.endsWith("+json") || type.endsWith("+xml")) return { kind: "text" };
  if (TEXTUAL_APPLICATION_SUBTYPES.has(type)) return { kind: "text" };
  const extension = BINARY_EXTENSIONS[type];
  return extension ? { kind: "binary", extension } : { kind: "unsupported" };
}

function mediaTypeOf(contentType: string): string {
  return contentType.split(";")[0].trim().toLowerCase();
}
