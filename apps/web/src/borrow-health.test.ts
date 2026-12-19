import { describe, expect, it } from "vitest";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import {
  borrowHealthFactor,
  borrowLltv,
  collateralForDebt,
  maxBorrowBps,
} from "./borrow-health";
import type { Book } from "./market";

const book: Book = {
  snapshot: { blockNumber: "1", timestamp: "1", stale: false },
  collateralPricing: {
    price: (3n * 10n ** 27n).toString(),
    lltv: ((WAD * 80n) / 100n).toString(),
  },
  bids: [],
  asks: [],
};

describe("borrow health factor", () => {
  it("uses the full maturity debt and the oracle's raw token units", () => {
    expect(borrowHealthFactor(2_000_000_000n, 2n * WAD, book)).toBe(2.4);
    expect(borrowHealthFactor(1_003_262n, WAD, book)).toBeCloseTo(
      2400 / 1.003262,
      8,
    );
  });

  it("identifies the liquidation boundary and undercollateralized borrows", () => {
    expect(borrowHealthFactor(2_400_000_000n, WAD, book)).toBe(1);
    expect(borrowHealthFactor(3_000_000_000n, WAD, book)).toBe(0.8);
    expect(borrowHealthFactor(1n, 0n, book)).toBe(0);
  });

  it("omits estimates when debt or fresh pricing is unavailable", () => {
    expect(borrowHealthFactor(0n, WAD, book)).toBeNull();
    expect(borrowHealthFactor(1n, WAD, null)).toBeNull();
    expect(
      borrowHealthFactor(1n, WAD, { ...book, collateralPricing: null }),
    ).toBeNull();
    expect(
      borrowHealthFactor(1n, WAD, {
        ...book,
        snapshot: { ...book.snapshot, stale: true },
      }),
    ).toBeNull();
    expect(
      borrowHealthFactor(1n, WAD, {
        ...book,
        collateralPricing: { price: "0", lltv: WAD.toString() },
      }),
    ).toBeNull();
  });
});

it("rounds the maximum LTV down to preserve 1.05 HF at maturity", () => {
  const lltv = (86n * WAD) / 100n;
  const bps = BigInt(maxBorrowBps(lltv));
  expect(bps).toBe(8190n);
  expect(lltv * 10000n * 100n).toBeGreaterThanOrEqual(bps * WAD * 105n);
  expect(lltv * 10000n * 100n).toBeLessThan((bps + 1n) * WAD * 105n);
  expect(maxBorrowBps(0n)).toBe(0);
});

describe("Blue market defaults", () => {
  it.each([
    [86, 80, 7619],
    [80, 86, 7619],
    [86, 86, 8190],
    [86, 0, 0],
  ])(
    "uses the tighter limit with Midnight %i and Blue %i",
    (midnight, blue, expected) => {
      const pricing = {
        price: "1",
        lltv: String((BigInt(midnight) * WAD) / 100n),
        blueLltv: String((BigInt(blue) * WAD) / 100n),
      };
      expect(maxBorrowBps(borrowLltv(pricing))).toBe(expected);
    },
  );
  it("rounds the collateral up and includes interest before computing HF", () => {
    const pricing = {
      price: String(487n * 10n ** 36n),
      lltv: String((86n * WAD) / 100n),
      blueLltv: String((80n * WAD) / 100n),
    };
    const debt = 25204106n;
    const collateral = collateralForDebt(
      debt,
      BigInt(pricing.price),
      maxBorrowBps(borrowLltv(pricing)),
    );
    expect(
      borrowHealthFactor(debt, collateral, {
        ...book,
        collateralPricing: pricing,
      }),
    ).toBeGreaterThanOrEqual(1.05);
  });
});
