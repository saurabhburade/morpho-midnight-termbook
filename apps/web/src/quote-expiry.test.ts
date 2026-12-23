import { describe, expect, it } from "vitest";
import { quoteExpiryHours, validQuoteExpiry } from "./market";

describe("limit quote expiry policy", () => {
  it.each([1, 24, 168, 72, NaN])(
    "fixes borrow expiry at 24 hours despite selected value %s",
    (hours) => {
      expect(quoteExpiryHours(false, hours)).toBe(24);
    },
  );

  it.each([1, 24, 72, 168])("preserves lending expiry of %s hours", (hours) => {
    expect(quoteExpiryHours(true, hours)).toBe(hours);
  });
});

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
