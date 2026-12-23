import { describe, expect, it } from "vitest";
import { parseUnits } from "viem";
import { settle } from "../../../packages/sdk/src/math.ts";
import { marketLendEstimate } from "./market-lend";

const tick = 4300;
describe("market lend payment budget", () => {
  it.each([6, 8, 18])(
    "derives partial-fill debt units from a fee-inclusive payment in %i decimals",
    (decimals) => {
      const budget = parseUnits("100", decimals);
      const max = parseUnits("1000", decimals);
      const fee = 5_000_000_000_000n;
      const result = marketLendEstimate(budget, max, tick, fee, budget * 10n);
      expect(result.units).toBeGreaterThan(budget);
      expect(result.units).toBeLessThan(max);
      expect(result.payment).toBeLessThanOrEqual(budget);
      expect(
        settle(false, tick, fee, result.units + 1n).buyerAssets,
      ).toBeGreaterThan(budget);
      expect(result.payment).toBe(
        settle(false, tick, fee, result.units).buyerAssets,
      );
      expect(result.executionFee).toBe(
        result.payment - settle(false, tick, fee, result.units).sellerAssets,
      );
      expect(result.interest).toBe(result.total - result.payment);
    },
  );

  it("100% consumes all native remaining units when their full payment fits, without rounding dust", () => {
    const max = 123456789n;
    const fee = 123456789012345n;
    const payment = settle(false, tick, fee, max).buyerAssets;
    const result = marketLendEstimate(payment, max, tick, fee, payment);
    expect(result.capacity).toBe(payment);
    expect(result.units).toBe(max);
    expect(result.payment).toBe(payment);
    expect(
      marketLendEstimate(payment + 100n, max, tick, fee, payment + 100n).units,
    ).toBe(max);
  });

  it("100% respects the selected source's payment balance rather than another source or face value", () => {
    const max = 1000000000n;
    const available = 40000000n;
    const result = marketLendEstimate(
      100000000n,
      max,
      tick,
      1_000_000_000_000n,
      available,
    );
    expect(result.capacity).toBe(available);
    expect(result.payment).toBeLessThanOrEqual(available);
    expect(result.units).toBeLessThan(max);
    expect(marketLendEstimate(100000000n, max, tick, 0n, 0n).units).toBe(0n);
    expect(marketLendEstimate(100000000n, max, tick, 0n, -1n).payment).toBe(0n);
  });

  it("never overspends even by one raw unit at fee and upward-rounding boundaries", () => {
    for (const fee of [0n, 1n, 123456789012345n]) {
      for (let budget = 0n; budget <= 100n; budget++) {
        const available = 87n;
        const result = marketLendEstimate(budget, 1000n, tick, fee, available);
        const cap = budget < available ? budget : available;
        expect(result.payment).toBeLessThanOrEqual(cap);
        if (result.units < 1000n)
          expect(
            settle(false, tick, fee, result.units + 1n).buyerAssets,
          ).toBeGreaterThan(cap);
      }
    }
    expect(marketLendEstimate(1n, 0n, tick, 0n, 1n).units).toBe(0n);
  });
});
