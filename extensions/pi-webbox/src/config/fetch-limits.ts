/** Resolves the fetch-specific settings that apply to the local page pipeline. */

import { DEFAULT_MAX_DOWNLOAD_SIZE } from "#src/constants.ts";
import { resolveByteSize } from "#src/support/bytes.ts";

import type { WebToolsConfig } from "./schema.ts";

/**
 * The effective maximum bytes a local download may read.
 *
 * Schema salvage drops an invalid value; this guard also keeps direct callers
 * safe. A limit must be a positive finite number of bytes.
 *
 * @param config - The parsed extension config.
 * @returns The configured limit, or the default.
 */
export function resolveMaxDownloadSize(config: WebToolsConfig): number {
  return resolveByteSize(config.fetch?.maxDownloadSize, DEFAULT_MAX_DOWNLOAD_SIZE);
}
