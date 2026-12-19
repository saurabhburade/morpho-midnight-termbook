import { expect, test } from "vitest";
import { marketRateSamples } from "./market-rate-series";
import type { MarketRateHistory } from "./market-rate";
import { linePath } from "./components/charts/xy/path";

function history(): MarketRateHistory {
  return {
    start: 0,
    end: 1200,
    mean: 5,
    lendCount: 2,
    borrowCount: 1,
    bars: [
      {
        timestamp: 300,
        lend: 4,
        borrow: 5,
        lastFillAt: { lend: 301, borrow: 302 },
        ohlc: { open: 4, high: 5, low: 4, close: 5 },
      },
      {
        timestamp: 900,
        lend: 6,
        borrow: null,
        lastFillAt: { lend: 901, borrow: null },
        ohlc: { open: 6, high: 6, low: 6, close: 6 },
      },
    ],
  };
}

test("rates start at zero and hold independently through quiet intervals", () => {
  const samples = marketRateSamples(history(), 300, true);
  expect(samples.map(({ lend, borrow }) => [lend, borrow])).toEqual([
    [0, 0],
    [4, 5],
    [4, 5],
    [6, 5],
    [6, 5],
  ]);
  expect(samples[0].lastFillAt).toEqual({ lend: null, borrow: null });
  expect(samples[2].lastFillAt).toEqual({ lend: 301, borrow: 302 });
  expect(samples[4].lastFillAt).toEqual({ lend: 901, borrow: 302 });
});

test("a genuine zero-rate fill replaces the previous rate", () => {
  const source = history();
  source.bars[1].lend = 0;
  expect(marketRateSamples(source, 300, true).at(-1)?.lend).toBe(0);
});

test("empty history starts at zero and public charts retain missing values", () => {
  expect(
    marketRateSamples({ ...history(), bars: [] }, 300, true).every(
      (sample) => sample.lend === 0 && sample.borrow === 0,
    ),
  ).toBe(true);
  expect(marketRateSamples(history(), 300, false)[2].lend).toBeNull();
  expect(marketRateSamples(undefined, 300, true)).toEqual([]);
});

test("step geometry changes at the next sample, including a two-point line", () => {
  expect(
    linePath(
      [
        { x: 0, y: 4 },
        { x: 10, y: 6 },
      ],
      "step-after",
    ),
  ).toBe("M0,4H10V6");
  expect(
    linePath(
      [
        { x: 0, y: 0 },
        { x: 10, y: 4 },
        { x: 20, y: 4 },
        { x: 30, y: 6 },
      ],
      "step-after",
    ),
  ).toBe("M0,0H10V4H20V4H30V6");
});
