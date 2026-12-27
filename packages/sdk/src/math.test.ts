import { describe, expect, test } from "vitest";
import {
  canonical,
  fixture,
  marketId,
  proposedTick,
  settle,
  tickPrice,
  unitsForBidPayment,
  unitsForCap,
  WAD,
} from "./index.ts";

describe("deployment math", () => {
  test("canonical CREATE2 identity and chain-domain isolation", () => {
    expect(marketId(canonical)).toBe(fixture.templateId);
    expect(marketId({ ...canonical, chainId: 31337n })).not.toBe(
      fixture.templateId,
    );
    expect(
      marketId({ ...canonical, maturity: canonical.maturity + 1n }),
    ).not.toBe(fixture.templateId);
  });

  test("exact bid sizing and floor/ceiling asymmetry at one raw unit", () => {
    const budget = 40_000_000_000n;
    const units = unitsForBidPayment(budget, 4300);
    expect(settle(true, 4300, 0n, units)).toEqual({
      buyerAssets: budget,
      sellerAssets: budget,
    });
    expect(settle(true, 4300, 0n, 1n).buyerAssets).toBe(0n);
    expect(settle(false, 4300, 0n, 1n).sellerAssets).toBe(1n);
  });

  test("native fee splits and maximum maker-side units", () => {
    const fee = 10n ** 15n;
    const units = 100_000_001n;
    for (const buy of [true, false]) {
      const { buyerAssets, sellerAssets } = settle(buy, 4300, fee, units);
      expect(buyerAssets).toBeGreaterThan(sellerAssets);
      const maxUnits = unitsForCap(
        buy ? buyerAssets : sellerAssets,
        tickPrice(4300),
        !buy,
      );
      const saturated = settle(buy, 4300, fee, maxUnits + 1n);
      expect(
        buy ? saturated.buyerAssets : saturated.sellerAssets,
      ).toBeGreaterThan(buy ? buyerAssets : sellerAssets);
    }
  });

  test("APR suggestion rounds toward higher native grid price", () => {
    const apr = WAD / 20n;
    const tenor = 7776000;
    const tick = proposedTick(apr, tenor, 4);
    const exact =
      (WAD * WAD * 365n * 86400n) / (WAD * 365n * 86400n + apr * BigInt(tenor));
    expect(tick % 4).toBe(0);
    expect(tickPrice(tick)).toBeGreaterThanOrEqual(exact);
    expect(tickPrice(tick - 4)).toBeLessThan(exact);
  });

  test("chooses the nearest 30-day grid rate that respects the maker limit", () => {
    const tenor = 30 * 86400;
    expect(proposedTick((7n * WAD) / 100n, tenor, 4, "up")).toBe(4404);
    expect(proposedTick((3n * WAD) / 100n, tenor, 4, "down")).toBe(4580);
    expect(tickPrice(proposedTick(0n, tenor, 4, "up"))).toBe(WAD);
    expect(() => proposedTick(WAD * 1_000_000_000n, tenor, 4, "up")).toThrow();
  });
});
