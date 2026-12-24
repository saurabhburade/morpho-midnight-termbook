import { afterEach, expect, it, vi } from "vitest";
import { DAY } from "./market";
import {
  depthRows,
  fixedApr,
  maturityUnits,
  rollingUnits,
  previewPrice,
} from "./midnight-order";

afterEach(() => vi.unstubAllGlobals());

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

it("rounds debt up and lending proceeds down", () => {
  expect(maturityUnits(101n, 800000000000000000n, "borrow")).toBe(127n);
  expect(maturityUnits(101n, 800000000000000000n, "lend")).toBe(126n);
});

it.each([
  ["borrow", "bids"],
  ["lend", "asks"],
] as const)(
  "quotes %s against the chosen Midnight maturity and amount",
  async (side, book) => {
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        data: {
          average_worst_price: "999000000000000000",
          available_units: "900000000",
        },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const signal = new AbortController().signal;
    expect(await previewPrice("term", side, 1500000n, signal)).toBe(
      999000000000000000n,
    );
    expect(fetch).toHaveBeenCalledWith(
      `https://api.morpho.org/v0/midnight/books/term/${book}/quote?assets=1500000`,
      { signal },
    );
  },
);

it("projects a dated quote at constant simple APR for custom rolling durations", () => {
  const price = 800000000000000000n;
  expect(rollingUnits(1000n, price, 90 * DAY, 45 * DAY, "lend")).toBe(1125n);
  expect(rollingUnits(1000n, price, 90 * DAY, 180 * DAY, "borrow")).toBe(1500n);
  expect(rollingUnits(101n, price, 90 * DAY, 90 * DAY, "borrow")).toBe(127n);
  expect(rollingUnits(101n, price, 90 * DAY, 45 * DAY, "lend")).toBe(113n);
  expect(rollingUnits(101n, price, 90 * DAY, 45 * DAY, "borrow")).toBe(114n);
  expect(rollingUnits(1000n, price, 0, 30 * DAY, "lend")).toBe(0n);
});
