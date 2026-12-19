import { describe, expect, it } from "vitest";
import { validQuoteExpiry } from "./market";

describe("quote expiry hours", () => {
  it.each([1, 6, 12, 24, 72, 168])("accepts %s whole hours", (hours) => {
    expect(validQuoteExpiry(hours)).toBe(true);
  });

  it.each([0, -1, 0.5, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])(
    "rejects invalid or unsafe expiry %s",
    (hours) => {
      expect(validQuoteExpiry(hours)).toBe(false);
    },
  );
});
