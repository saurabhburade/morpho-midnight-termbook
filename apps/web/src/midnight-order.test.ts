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

it("builds cumulative loan depth and distinguishes simple APR from compounded APY", () => {
  const levels = ["1000000", "2300000"].map((assets, tick) => ({
    assets,
    tick,
    price: "800000000000000000",
    units: "0",
  }));
  const rows = depthRows(levels, (365 * DAY) / 2);
  expect(rows.map((r) => r.total)).toEqual([1000000n, 3300000n]);
  expect(rows[0].apr).toBeCloseTo(50);
  expect(rows[0].apy).toBeCloseTo(56.25);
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
