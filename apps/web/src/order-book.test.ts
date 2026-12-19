import { describe, expect, it } from "vitest";
import { zeroAddress, zeroHash } from "viem";
import { capacity, bookValue, DAY, type QuoteRow } from "./market";
import { bookLevels, quoteApy } from "./order-book";

const quote: QuoteRow = {
  id: zeroHash,
  maker: zeroAddress,
  buy: true,
  tick: 3372,
  tenor: 365 * DAY,
  expiry: "1999999999",
  status: "active",
  unitPrice: "500000000000000000",
  indicatedAprWad: "1000000000000000000",
  remaining: "10000000000",
  estimatedUnits: "2000000000",
  settlementFee: "10000000000000000",
  fundingSource: "wallet",
  funding: "10000000000",
  allowedTaker: zeroAddress,
};

describe("order book amounts", () => {
  it("shows collateral-limited ask size in the quotes table", () => {
    const ask = {
      ...quote,
      buy: false,
      remaining: "75000000",
      availableAssets: "45332980",
    };
    expect(capacity(ask)).toBe(45332980n);
  });
  it("shows executable USDC principal rather than debt at maturity", () => {
    expect(bookLevels([quote])[0].size).toBe(1000000000n);
    expect(bookLevels([{ ...quote, buy: false }])[0].size).toBe(1000000000n);
  });

  it("uses limited fill capacity instead of the remaining quote budget", () => {
    expect(
      bookLevels([{ ...quote, estimatedUnits: "200000000" }])[0].size,
    ).toBe(100000000n);
  });

  it("accumulates principal in display order", () => {
    const levels = bookLevels([
      quote,
      { ...quote, estimatedUnits: "4000000000" },
    ]);
    expect(levels.map(({ total }) => total)).toEqual([
      1000000000n,
      3000000000n,
    ]);
    expect(bookLevels([])).toEqual([]);
  });
});

describe("order book display order", () => {
  const bids = [
    { ...quote, tick: 3235, unitPrice: "990000000000000000" },
    { ...quote, tick: 3237, unitPrice: "980000000000000000" },
    { ...quote, tick: 3239, unitPrice: "970000000000000000" },
  ];

  it("shows the highest bid APY first and accumulates sizes in display order", () => {
    const levels = bookLevels(bids);
    expect(levels.map(({ row }) => row.unitPrice)).toEqual([
      "970000000000000000",
      "980000000000000000",
      "990000000000000000",
    ]);
    expect(levels.map(({ apy }) => apy)).toEqual([
      expect.closeTo((1 / 0.97 - 1) * 100, 10),
      expect.closeTo((1 / 0.98 - 1) * 100, 10),
      expect.closeTo((1 / 0.99 - 1) * 100, 10),
    ]);
    expect(levels.map(({ total }) => total)).toEqual([
      levels[0].size,
      levels[0].size + levels[1].size,
      levels[0].size + levels[1].size + levels[2].size,
    ]);
    expect(bids[0].unitPrice).toBe("990000000000000000");
  });

  it("applies the visible depth after sorting bids", () => {
    expect(bookLevels(bids, 2).map(({ row }) => row.unitPrice)).toEqual([
      "970000000000000000",
      "980000000000000000",
    ]);
  });
});

describe("quote APY", () => {
  it("compounds the tenor return instead of relabeling simple APR", () => {
    const halfYear = {
      ...quote,
      tenor: (365 * DAY) / 2,
      unitPrice: "950000000000000000",
    };
    expect(quoteApy(halfYear)).toBeCloseTo(((1 / 0.95) ** 2 - 1) * 100, 10);
    expect(quoteApy(quote)).toBeCloseTo(100, 10);
  });

  it("supports zero yield and unavailable annualized rates", () => {
    expect(quoteApy({ ...quote, unitPrice: "1000000000000000000" })).toBe(0);
    expect(quoteApy({ ...quote, unitPrice: "0" })).toBeNull();
    expect(quoteApy({ ...quote, tenor: 0 })).toBeNull();
    expect(quoteApy({ ...quote, tenor: 1, unitPrice: "1" })).toBeNull();
  });
});

describe("order book labels", () => {
  it("keeps large adjacent sizes and totals short", () => {
    expect(bookValue(5984191370763n, 6)).toBe("5,984,191");
    expect(bookValue(5981317762066n, 6)).toBe("5,981,318");
    expect(bookValue(311222341903n, 6)).toBe("311,222.3");
    expect(bookValue(5984191370763n, 6, true)).toBe("5.98M");
  });

  it("preserves short amounts and avoids rounding tiny values to zero", () => {
    expect(bookValue(10105580n, 6)).toBe("10.10558");
    expect(bookValue(703271683n, 6)).toBe("703.271683");
    expect(bookValue(10105580n, 6, true)).toBe("10.11");
    expect(bookValue(1n, 18)).toBe("1.000e-18");
  });
});
