import { expect, test } from "vitest";
import { executionApy, executionApr } from "./yield.ts";

test("annualizes executed principal independently for lenders and borrowers", () => {
  expect(executionApy(106n, 100n, 365 * 86400)).toBeCloseTo(6, 10);
  expect(executionApy(106n, 100n, (365 * 86400) / 2)).toBeCloseTo(12.36, 10);
  expect(executionApy(106n, 99n, 365 * 86400)).toBeCloseTo(7.0707070707, 8);
  expect(executionApy(100n, 100n, 86400)).toBe(0);
});

test("preserves a small return on large integer token amounts", () => {
  const principal = 2n ** 120n;
  const units = (principal * 101n) / 100n;
  expect(executionApy(units, principal, 365 * 86400)).toBeCloseTo(1, 10);
});

test("rejects missing principal, units or duration", () => {
  expect(executionApy(100n, 0n, 86400)).toBeNull();
  expect(executionApy(0n, 100n, 86400)).toBeNull();
  expect(executionApy(100n, 100n, 0)).toBeNull();
});

test("APR annualizes the term return without reinvestment", () => {
  expect(executionApr(106n, 100n, (365 * 86400) / 2)).toBeCloseTo(12, 10);
  expect(executionApr(321380n, 320000n, 30 * 86400)).toBeCloseTo(5.246875, 10);
  expect(executionApr(100n, 100n, 86400)).toBe(0);
  expect(executionApr(100n, 0n, 86400)).toBeNull();
  expect(executionApr(0n, 100n, 86400)).toBeNull();
  expect(executionApr(100n, 100n, 0)).toBeNull();
});
