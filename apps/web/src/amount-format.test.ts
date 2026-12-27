import { expect, test } from "vitest";
import {
  display,
  formatHealth,
  formatTokenAmount,
  formatTokenUnits,
} from "./market";

test("groups large amounts without losing digits to floating point", () => {
  const raw = 9_007_199_254_740_993_123456n;
  expect(formatTokenUnits(raw, 6)).toBe("9,007,199,254,740,993.123456");
  expect(display(raw, 6, true)).toBe("9,007,199,254,740,993.12");
  expect(formatHealth(12345.678)).toBe("12,345.68");
});

test("rounds collateral while keeping small nonzero amounts visible", () => {
  expect(formatTokenAmount("0.096157206067957659")).toBe("0.096157");
  expect(formatTokenAmount("9999.9999999")).toBe("10,000");
  expect(formatTokenUnits(2641n, 8)).toBe("0.00002641");
  expect(formatTokenUnits(1n, 8)).toBe("0.00000001");
  expect(formatTokenUnits(1n, 18)).toBe("<0.00000001");
  expect(formatTokenUnits(0n, 18)).toBe("0");
  expect(display(1n, 6, true)).toBe("<0.01");
  expect(display(0n, 6, true)).toBe("0.00");
});
