import { APR_FLAG } from "../../../packages/sdk/src/quote.ts";
import {
  aprUnits,
  prices,
  settle,
  unitsForCap,
} from "../../../packages/sdk/src/math.ts";

/** Convert a total payment budget into native debt units without overspending. */
export function marketLendEstimate(
  budget: bigint,
  maxUnits: bigint,
  tick: number,
  fee: bigint,
  available: bigint,
  tenor?: number,
) {
  const limit = maxUnits > 0n ? maxUnits : 0n;
  const fullPayment = settle(false, tick, fee, limit, tenor).buyerAssets;
  const funding = available > 0n ? available : 0n;
  const capacity = fullPayment < funding ? fullPayment : funding;
  const spend = budget <= 0n ? 0n : budget < capacity ? budget : capacity;
  // Preserve the full native remaining amount at 100%, including its final unit.
  const affordable =
    spend >= fullPayment
      ? limit
      : tick >= APR_FLAG && tenor
        ? aprUnits(spend, tick, tenor)
        : unitsForCap(spend, prices(false, tick, fee).buyer, true);
  const units = affordable < limit ? affordable : limit;
  const settlement = settle(false, tick, fee, units, tenor);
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
