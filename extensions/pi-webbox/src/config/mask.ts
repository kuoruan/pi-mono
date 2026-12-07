/** Presentation primitive for API keys: never print one in full. */
const MASK_VISIBLE_CHARS = 4;
/** Characters a key must keep hidden for the partial form to be worth showing. */
const MIN_HIDDEN_CHARS = 4;
const FULLY_MASKED = "***";

const UNSET_LABEL = "(not set)";

/**
 * Masks a key for display.
 *
 * A key of 12 characters or fewer is masked whole: showing all but the last
 * four would disclose two thirds of it.
 *
 * @param key - The key to mask, if any.
 * @returns `(not set)` for an absent key, `***` for a short one, otherwise
 * `head...tail`.
 */
export function maskApiKey(key: string | undefined): string {
  if (!key) return UNSET_LABEL;
  if (key.length <= MASK_VISIBLE_CHARS * 2 + MIN_HIDDEN_CHARS) return FULLY_MASKED;
  const head = key.slice(0, MASK_VISIBLE_CHARS);
  const tail = key.slice(-MASK_VISIBLE_CHARS);
  return `${head}...${tail}`;
}
