import { prices, settle, unitsForCap } from "../../../packages/sdk/src/math.ts";

/** Convert a total payment budget into native debt units without overspending. */
export function marketLendEstimate(
  budget: bigint,
  maxUnits: bigint,
  tick: number,
  fee: bigint,
  available: bigint,
) {
  const limit = maxUnits > 0n ? maxUnits : 0n;
  const fullPayment = settle(false, tick, fee, limit).buyerAssets;
  const funding = available > 0n ? available : 0n;
  const capacity = fullPayment < funding ? fullPayment : funding;
  const spend = budget <= 0n ? 0n : budget < capacity ? budget : capacity;
  // Preserve the full native remaining amount at 100%, including its final unit.
  const affordable =
    spend >= fullPayment
      ? limit
      : unitsForCap(spend, prices(false, tick, fee).buyer, true);
  const units = affordable < limit ? affordable : limit;
  const settlement = settle(false, tick, fee, units);
  return {
    capacity,
    fullPayment,
    units,
    payment: settlement.buyerAssets,
    total: units,
    interest: units - settlement.buyerAssets,
    executionFee: settlement.buyerAssets - settlement.sellerAssets,
  };
}
