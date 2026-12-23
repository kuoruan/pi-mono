import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { firstEnvVar, isNullOrUndef, ownValue, readEnvVar } from "#src/support/values.ts";

const NAMES = ["PI_WEBBOX_TEST_UPPER", "pi_webbox_test_upper", "PI_WEBBOX_TEST_OTHER"];

beforeEach(() => {
  for (const name of NAMES) delete process.env[name];
});

afterEach(() => {
  for (const name of NAMES) delete process.env[name];
});

describe("isNullOrUndef", () => {
  it("matches only null and undefined", () => {
    expect(isNullOrUndef(null)).toBe(true);
    expect(isNullOrUndef(undefined)).toBe(true);
    expect(isNullOrUndef(0)).toBe(false);
    expect(isNullOrUndef("")).toBe(false);
    expect(isNullOrUndef(false)).toBe(false);
    expect(isNullOrUndef({})).toBe(false);
  });
});

describe("readEnvVar", () => {
  it("reads either case and trims what it finds", () => {
    process.env.pi_webbox_test_upper = "  value  ";
    expect(readEnvVar("PI_WEBBOX_TEST_UPPER")).toBe("value");
  });

  it("treats blank as not set", () => {
    process.env.PI_WEBBOX_TEST_UPPER = "   ";
    expect(readEnvVar("PI_WEBBOX_TEST_UPPER")).toBeUndefined();
  });

  it("falls through a blank upper-case variable to the lower-case one", () => {
    process.env.PI_WEBBOX_TEST_UPPER = "";
    process.env.pi_webbox_test_upper = "lower";
    expect(readEnvVar("PI_WEBBOX_TEST_UPPER")).toBe("lower");
  });
});

describe("firstEnvVar", () => {
  it("takes the first name that is set, and says which it was", () => {
    process.env.PI_WEBBOX_TEST_OTHER = "second";
    expect(firstEnvVar(["PI_WEBBOX_TEST_UPPER", "PI_WEBBOX_TEST_OTHER"])).toEqual({
      value: "second",
      envVar: "PI_WEBBOX_TEST_OTHER",
    });
  });

  it("reads the declared case only", () => {
    process.env.pi_webbox_test_upper = "lower";
    expect(firstEnvVar(["PI_WEBBOX_TEST_UPPER"])).toBeUndefined();
  });

  it("is undefined when nothing is declared", () => {
    expect(firstEnvVar(undefined)).toBeUndefined();
  });
});

describe("ownValue", () => {
  it("reads an own entry", () => {
    expect(ownValue({ acme: "key" }, "acme")).toBe("key");
  });

  it("refuses an inherited name, which a provider may well be called", () => {
    expect(ownValue({ acme: "key" }, "constructor")).toBeUndefined();
    expect(ownValue({ acme: "key" }, "toString")).toBeUndefined();
  });

  it("is undefined when the map is absent or has no such key", () => {
    expect(ownValue(undefined, "acme")).toBeUndefined();
    expect(ownValue({ acme: "key" }, "other")).toBeUndefined();
  });
});
