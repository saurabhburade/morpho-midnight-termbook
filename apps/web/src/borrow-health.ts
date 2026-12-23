import { ORACLE_PRICE_SCALE } from "../../../packages/sdk/src/chain.ts";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import { ceilDiv } from "../../../packages/sdk/src/math.ts";
import type { Book } from "./market";

const MIN_BORROW_HEALTH_FACTOR_BPS = 11_000n;
export const MIN_BORROW_HEALTH_FACTOR =
  Number(MIN_BORROW_HEALTH_FACTOR_BPS) / 10_000;

export const getHealthFactorColor = (
  value: number | string | null | undefined,
) => {
  if (value == null || (typeof value === "string" && value.trim() === ""))
    return "text-muted-foreground";
  const hf = Number(value);
  if (!Number.isFinite(hf)) return "text-muted-foreground";
  if (hf < 1) return "text-red-500";
  if (hf < 1.5) return "text-orange-500";
  if (hf < 2) return "text-yellow-500";
  return "text-green-500";
};

export function borrowLltv(pricing: Book["collateralPricing"]) {
  if (!pricing) return 0n;
  const midnight = BigInt(pricing.lltv);
  const blue = BigInt(pricing.blueLltv ?? pricing.lltv);
  if (blue <= 0n || blue > WAD || midnight <= 0n || midnight > WAD) return 0n;
  return blue < midnight ? blue : midnight;
}

// Round the value in raw loan units up before converting to collateral units.
export function collateralForDebt(debt: bigint, price: bigint, ltvBps: number) {
  if (debt <= 0n || price <= 0n || ltvBps <= 0) return 0n;
  const value = ceilDiv(debt * 10000n, BigInt(ltvBps));
  return ceilDiv(value * ORACLE_PRICE_SCALE, price);
}

export function borrowHealthFactor(
  debt: bigint,
  collateral: bigint,
  book: Book | null,
): number | null {
  const pricing = book?.collateralPricing;
  if (!pricing || book.snapshot.stale || debt <= 0n || collateral < 0n)
    return null;
  const price = BigInt(pricing.price);
  const lltv = borrowLltv(pricing);
  if (price <= 0n || lltv <= 0n) return null;

  const collateralValue = (collateral * price) / ORACLE_PRICE_SCALE;
  const maxDebt = (collateralValue * lltv) / WAD;
  return Number((maxDebt * WAD) / debt) / Number(WAD);
}

// Reserve the configured minimum health factor at maturity. Round down.
export function maxBorrowBps(lltv: bigint) {
  return Number(
    (lltv * 10_000n * 10_000n) / (MIN_BORROW_HEALTH_FACTOR_BPS * WAD),
  );
}
