/**
 * Unit tests for the key-masking primitive.
 *
 * The rule that matters: a rendered key must never show every character. Short
 * keys are masked whole, so there is no length at which `head...tail` becomes
 * the key itself.
 */

import { describe, expect, it } from "vitest";

import { maskApiKey } from "#src/config/mask.ts";

describe("maskApiKey", () => {
  it("renders an unset key as (not set)", () => {
    expect(maskApiKey(undefined)).toBe("(not set)");
    expect(maskApiKey("")).toBe("(not set)");
  });

  it.each(["abc", "sk-1234", "sk-12345", "secret-key", "abcdefghijkl"])(
    "masks the whole of the short key %s",
    (key) => {
      expect(maskApiKey(key)).toBe("***");
    },
  );

  it("shows head and tail once enough characters stay hidden", () => {
    expect(maskApiKey("abcdefghijklm")).toBe("abcd...jklm");
    expect(maskApiKey("tvly-abcdefgh1234")).toBe("tvly...1234");
    expect(maskApiKey("sk-live-0123456789mnop")).toBe("sk-l...mnop");
  });

  it("never reveals a short key in full", () => {
    for (let length = 1; length <= 12; length++) {
      const key = "k".repeat(length);
      expect(maskApiKey(key)).not.toContain(key);
    }
  });
});
