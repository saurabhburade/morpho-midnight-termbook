import { describe, expect, it } from "vitest";
import { settle } from "../../../packages/sdk/src/math.ts";
import { borrowHealthFactor } from "./borrow-health";
import { amount, DAY, rollingMaturity } from "./market";
import {
  collateralDraft,
  maturityEstimate,
  limitQuoteTerms,
} from "./quote-estimate";

const orderBook = {
  snapshot: { timestamp: "1", blockNumber: "1", stale: false },
  tickSpacing: 4,
  bids: [],
  asks: [],
};

describe("limit quote estimates", () => {
  it.each([
    [true, "7.00", 4404, "7.08"],
    [false, "3.00", 4580, "2.94"],
  ] as const)(
    "shows the signed rate and maturity amount for buy=%s",
    (buy, apr, tick, label) => {
      const terms = limitQuoteTerms(
        { cap: "10,000", apr, buy },
        30 * DAY,
        6,
        orderBook,
      );
      expect(terms?.tick).toBe(tick);
      expect(terms?.apr.toFixed(2)).toBe(label);
      expect(terms?.estimate).toMatchObject({ principal: 10_000_000_000n });
      const { buyerAssets, sellerAssets } = settle(
        buy,
        tick,
        0n,
        terms?.estimate?.total ?? 0n,
      );
      expect(buy ? buyerAssets : sellerAssets).toBe(10_000_000_000n);
    },
  );

  it("uses the selected tenor and token decimals", () => {
    const input = { cap: "2.5", apr: "10", buy: true };
    const terms = limitQuoteTerms(input, 90 * DAY, 18, orderBook);
    expect(terms?.estimate?.principal).toBe(2_500_000_000_000_000_000n);
    expect(terms?.tick).not.toBe(
      limitQuoteTerms(input, 30 * DAY, 18, orderBook)?.tick,
    );
  });

  it("supports zero APR", () => {
    const terms = limitQuoteTerms(
      { cap: "100", apr: "0", buy: true },
      30 * DAY,
      6,
      orderBook,
    );
    expect(terms?.apr).toBe(0);
    expect(terms?.estimate).toEqual({
      principal: 100_000_000n,
      interest: 0n,
      total: 100_000_000n,
      roi: 0,
    });
  });

  it.each([
    ["", "5.25", 30 * DAY],
    ["0", "5.25", 30 * DAY],
    ["1.0000001", "5.25", 30 * DAY],
    ["100", "", 30 * DAY],
    ["100", "5.", 30 * DAY],
    ["100", "-1", 30 * DAY],
    ["100", "5.123456789", 30 * DAY],
    ["100", "5.25", 0],
    ["100", "5.25", 0.5],
  ])(
    "omits estimates for incomplete or invalid inputs: %s, %s, %s",
    (cap, apr, tenor) => {
      expect(
        limitQuoteTerms({ cap, apr, buy: true }, tenor, 6, orderBook)
          ?.estimate ?? null,
      ).toBeNull();
    },
  );

  it("requires a current grid and rejects an unreachable lend minimum", () => {
    const input = { cap: "100", apr: "7.00", buy: true };
    expect(limitQuoteTerms(input, 30 * DAY, 6, null)).toBeNull();
    expect(
      limitQuoteTerms(input, 30 * DAY, 6, {
        ...orderBook,
        snapshot: { ...orderBook.snapshot, stale: true },
      }),
    ).toBeNull();
    expect(
      limitQuoteTerms(
        { ...input, apr: "100000000000" },
        30 * DAY,
        6,
        orderBook,
      ),
    ).toBeNull();
  });
});

describe("market borrow estimates", () => {
  it("uses net proceeds and the exact debt due at maturity", () => {
    const estimate = maturityEstimate(10_000_000_000n, 10_043_150_684n);
    expect(estimate?.interest).toBe(43_150_684n);
    expect(estimate?.roi.toFixed(2)).toBe("0.43");
    expect(estimate?.total).toBe(10_043_150_684n);
  });

  it("omits the breakdown without proceeds", () => {
    expect(maturityEstimate(0n, 0n)).toBeNull();
  });
});

describe("fork collateral", () => {
  const book = {
    snapshot: { timestamp: "1", blockNumber: "1", stale: false },
    bids: [],
    asks: [],
    collateralPricing: {
      price: (500n * 10n ** 36n).toString(),
      lltv: "840000000000000000",
    },
  };
  const estimate = maturityEstimate(1_000_000n, 1_008_219n);
  const tokens = { loanDecimals: 6, collateralDecimals: 8 };
  it("quotes 8-decimal cbBTC per 1,000 USDC and rounds up at maturity", () => {
    expect(collateralDraft(estimate, tokens, book)).toEqual({
      collateralPerUnitWad: 2619173000000000n,
      maxCollateral: "0.00002641",
    });
  });
  it("suggests at least 1.1 HF and rejects collateral sized for the previous 1.05 minimum", () => {
    const suggested = collateralDraft(estimate, tokens, book);
    const debt = estimate?.total ?? 0n;
    const collateral = amount(
      suggested.maxCollateral,
      tokens.collateralDecimals,
    );
    expect(borrowHealthFactor(debt, collateral, book)).toBeGreaterThanOrEqual(
      1.1,
    );
    expect(
      collateralDraft(estimate, tokens, book, "0.00002521")
        .collateralPerUnitWad,
    ).toBe(0n);
  });
  it("uses the Blue limit, allows lower LTV, and rejects a target above the 1.1 floor", () => {
    const blueBook = {
      ...book,
      collateralPricing: {
        ...book.collateralPricing,
        blueLltv: "735000000000000000",
      },
    };
    const suggested = collateralDraft(estimate, tokens, blueBook);
    expect(suggested.collateralPerUnitWad).toBe(2993564000000000n);
    const extra = collateralDraft(estimate, tokens, blueBook, "0.5");
    expect(extra.maxCollateral).toBe("0.5");
    expect(extra.collateralPerUnitWad).toBe(
      (50000000n * 10n ** 18n) / 1008220n,
    );
    for (const value of ["", "0.00002521", "0.500000001"]) {
      expect(
        collateralDraft(estimate, tokens, blueBook, value).collateralPerUnitWad,
      ).toBe(0n);
    }
  });
  it("scales the same price for an 18-decimal loan", () => {
    const other = {
      ...book,
      collateralPricing: {
        ...book.collateralPricing,
        price: (500n * 10n ** 48n).toString(),
      },
    };
    expect(
      collateralDraft(
        maturityEstimate(10n ** 18n, 1_008_219_178_082_191_780n),
        { ...tokens, loanDecimals: 18 },
        other,
      ),
    ).toEqual({
      collateralPerUnitWad: 2620n,
      maxCollateral: "0.00002642",
    });
  });
  it("does not suggest collateral from stale or missing prices", () => {
    for (const source of [
      null,
      { ...book, snapshot: { ...book.snapshot, stale: true } },
    ])
      expect(collateralDraft(estimate, tokens, source)).toEqual({
        collateralPerUnitWad: 0n,
        maxCollateral: "",
      });
  });
});

it("describes maturity relative to each fill until execution", () => {
  expect(rollingMaturity(DAY)).toBe("1 day after each fill");
  expect(rollingMaturity(30 * DAY)).toBe("30 days after each fill");
});

describe("Anvil APR limit pricing", () => {
  it.each([
    [true, "8.00", 100657535n],
    [false, "10.00", 100821918n],
  ] as const)(
    "uses signed APR across grid changes (buy=%s)",
    (buy, apr, total) => {
      for (const tickSpacing of [1, 4]) {
        const terms = limitQuoteTerms(
          { cap: "100", apr, buy },
          30 * DAY,
          6,
          { ...orderBook, tickSpacing },
          31337,
        );
        expect(terms?.apr).toBe(Number(apr));
        expect(terms?.estimate).toMatchObject({ principal: 100000000n, total });
        if (!terms) throw new Error("Missing quote terms");
        expect(settle(buy, terms.tick, 0n, total, 30 * DAY)).toEqual({
          buyerAssets: 100000000n,
          sellerAssets: 100000000n,
        });
      }
    },
  );
});

it("keeps Base tick pricing until a product confirms APR support", () => {
  const terms = (supported?: boolean, zeroFees = true, apr = "7.00") =>
    limitQuoteTerms(
      { cap: "100", apr, buy: true },
      30 * DAY,
      6,
      { ...orderBook, zeroFees },
      8453,
      supported,
    );
  expect(terms()?.tick).toBe(4404);
  expect(terms(false, false)?.tick).toBe(4404);
  expect(terms(true)?.tick).toBe(0x8000 + 700);
  expect(terms(true, true, "8.00")?.estimate?.total).toBe(100657535n);
  expect(terms(true, false)).toBeNull();
  expect(terms(true, true, "8.001")).toBeNull();
  expect(terms(true, true, "327.68")).toBeNull();
  expect(terms(true, true, "0")?.estimate?.total).toBe(100000000n);
});
