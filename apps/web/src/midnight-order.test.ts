import { expect, it } from "vitest";
import { DAY } from "./market";
import { depthRows, fixedApr } from "./midnight-order";

it("groups price ticks by displayed APR before accumulating loan depth", () => {
  const levels = [
    { assets: "900000", tick: 1, price: "950110000000000000", units: "0" },
    { assets: "1000000", tick: 2, price: "950120000000000000", units: "0" },
    { assets: "3000000", tick: 3, price: "950200000000000000", units: "0" },
  ];
  const rows = depthRows(levels, 365 * DAY);
  expect(rows).toMatchObject([
    { label: "5.25%", size: 1900000n, total: 1900000n },
    { label: "5.24%", size: 3000000n, total: 4900000n },
  ]);
  expect(rows[0].entries[0].price).toBe(levels[0].price);
});

it("computes simple APR for valid prices and maturities", () => {
  expect(fixedApr(800000000000000000n, (365 * DAY) / 2)).toBeCloseTo(50);
  expect(fixedApr(800000000000000000n, 0)).toBeNull();
  expect(fixedApr(0n, DAY)).toBeNull();
});
