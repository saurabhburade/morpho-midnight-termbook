import { describe, expect, it } from "vitest";
import { borrowHealthFactor } from "./borrow-health";
import { amount, DAY, rollingMaturity } from "./market";
import {
  collateralDraft,
  marketBorrowEstimate,
  quoteEstimate,
} from "./quote-estimate";

describe("limit quote estimates", () => {
  it("calculates simple interest and term ROI from the principal", () => {
    const estimate = quoteEstimate("10,000", "5.25", 30 * DAY, 6);
    expect(estimate?.principal).toBe(10_000_000_000n);
    expect(estimate?.interest).toBe(43_150_684n);
    expect(estimate?.total).toBe(10_043_150_684n);
    expect(estimate?.roi).toBeCloseTo(0.4315068493);
  });

  it("updates for the tenor, amount, APR, and token decimals", () => {
    const estimate = quoteEstimate("2.5", "10", 365 * DAY, 18);
    expect(estimate).toEqual({
      principal: 2_500_000_000_000_000_000n,
      interest: 250_000_000_000_000_000n,
      total: 2_750_000_000_000_000_000n,
      roi: 10,
    });
    expect(quoteEstimate("10,000", "5.25", 90 * DAY, 6)?.roi).toBeCloseTo(
      1.2945205479,
    );
  });

  it("supports zero APR", () => {
    expect(quoteEstimate("100", "0", 30 * DAY, 6)).toEqual({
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
      expect(quoteEstimate(cap, apr, tenor, 6)).toBeNull();
    },
  );
});

describe("market borrow estimates", () => {
  it("uses net proceeds and the exact debt due at maturity", () => {
    const estimate = marketBorrowEstimate(10_000_000_000n, 10_043_150_684n);
    expect(estimate?.interest).toBe(43_150_684n);
    expect(estimate?.roi.toFixed(2)).toBe("0.43");
    expect(estimate?.total).toBe(10_043_150_684n);
  });

  it("omits the breakdown without proceeds", () => {
    expect(marketBorrowEstimate(0n, 0n)).toBeNull();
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
  const draft = { cap: "1", apr: "10" };
  const tokens = { loanDecimals: 6, collateralDecimals: 8 };
  it("quotes 8-decimal cbBTC per 1,000 USDC and rounds up at maturity", () => {
    expect(collateralDraft(draft, 30 * DAY, tokens, book)).toEqual({
      collateralPerUnitWad: 2619173000000000n,
      maxCollateral: "0.00002641",
    });
  });
  it("suggests at least 1.1 HF and rejects collateral sized for the previous 1.05 minimum", () => {
    const suggested = collateralDraft(draft, 30 * DAY, tokens, book);
    const debt = quoteEstimate(draft.cap, draft.apr, 30 * DAY, 6)?.total ?? 0n;
    const collateral = amount(
      suggested.maxCollateral,
      tokens.collateralDecimals,
    );
    expect(borrowHealthFactor(debt, collateral, book)).toBeGreaterThanOrEqual(
      1.1,
    );
    expect(
      collateralDraft(draft, 30 * DAY, tokens, book, "0.00002521")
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
    const suggested = collateralDraft(draft, 30 * DAY, tokens, blueBook);
    expect(suggested.collateralPerUnitWad).toBe(2993564000000000n);
    const extra = collateralDraft(draft, 30 * DAY, tokens, blueBook, "0.5");
    expect(extra.maxCollateral).toBe("0.5");
    expect(extra.collateralPerUnitWad).toBe(
      (50000000n * 10n ** 18n) / 1008220n,
    );
    for (const value of ["", "0.00002521", "0.500000001"]) {
      expect(
        collateralDraft(draft, 30 * DAY, tokens, blueBook, value)
          .collateralPerUnitWad,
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
      collateralDraft(draft, 30 * DAY, { ...tokens, loanDecimals: 18 }, other),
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
      expect(collateralDraft(draft, 30 * DAY, tokens, source)).toEqual({
        collateralPerUnitWad: 0n,
        maxCollateral: "",
      });
  });
});

it("describes maturity relative to each fill until execution", () => {
  expect(rollingMaturity(DAY)).toBe("1 day after each fill");
  expect(rollingMaturity(30 * DAY)).toBe("30 days after each fill");
});
