import { formatUnits } from "viem";
import { borrowLltv, collateralForDebt, maxBorrowBps } from "./borrow-health";
import {
  ceilDiv,
  indicatedApr,
  limitPriceCode,
  aprUnits,
  settle,
  tickPrice,
  unitsForCap,
} from "../../../packages/sdk/src/math.ts";
import type { Book, Deployment, QuoteInput } from "./market";
import {
  APR_FLAG,
  CANCELLATION,
  WAD,
} from "../../../packages/sdk/src/quote.ts";
import { amount } from "./market";

export function limitQuoteTerms(
  { cap, apr, buy }: Pick<QuoteInput, "cap" | "apr" | "buy">,
  tenor: number,
  decimals: number,
  book: Book | null,
  chainId = 1,
  supportsExactApr = false,
) {
  if (
    !book?.tickSpacing ||
    book.snapshot.stale ||
    !/^\d+(\.\d{1,8})?$/.test(apr)
  )
    return null;

  let tick: number;
  try {
    tick = limitPriceCode(
      chainId,
      amount(apr, 16),
      tenor,
      book.tickSpacing,
      buy,
      supportsExactApr,
    );
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
  const capAssets = amount(cap, decimals);
  if (tick >= APR_FLAG) {
    if (book.zeroFees === false) return null;
    const units = aprUnits(capAssets, tick, tenor);
    return {
      tick,
      apr: Number(apr),
      estimate:
        capAssets < CANCELLATION && units <= CANCELLATION
          ? maturityEstimate(capAssets, units)
          : null,
    };
  }
  const price = tickPrice(tick);
  let units = unitsForCap(capAssets, price, !buy);
  if (units > CANCELLATION) units = CANCELLATION;
  const { buyerAssets, sellerAssets } = settle(buy, tick, 0n, units);
  return {
    tick,
    apr: Number(indicatedApr(price, tenor)) / 1e16,
    estimate:
      capAssets < CANCELLATION
        ? maturityEstimate(buy ? buyerAssets : sellerAssets, units)
        : null,
  };
}

export function maturityEstimate(principal: bigint, total: bigint) {
  if (principal <= 0n) return null;
  const interest = total - principal;
  return {
    principal,
    interest,
    total,
    roi: (Number(interest) / Number(principal)) * 100,
  };
}

// Quote rates are collateral raw units per 1,000 whole debt units.
// Match the contract's two upward roundings, including for 8-decimal tokens.
export function collateralDraft(
  estimate: ReturnType<typeof maturityEstimate>,
  deployment: Pick<Deployment, "loanDecimals" | "collateralDecimals">,
  book: Book | null,
  collateral?: string,
) {
  const price = BigInt(book?.collateralPricing?.price ?? 0);
  const bps = maxBorrowBps(borrowLltv(book?.collateralPricing));
  if (
    !estimate ||
    book?.snapshot.stale ||
    price <= 0n ||
    !Number.isSafeInteger(bps) ||
    bps <= 0
  )
    return { collateralPerUnitWad: 0n, maxCollateral: "" };
  const thousand = 1000n * 10n ** BigInt(deployment.loanDecimals);
  const rate = collateralForDebt(thousand, price, bps);
  const perUnit = ceilDiv(rate * WAD, thousand);
  const debt = estimate.total + 1n;
  const minimum = ceilDiv(debt * perUnit, WAD);
  const cap =
    collateral === undefined
      ? minimum
      : amount(collateral, deployment.collateralDecimals);
  // Scale collateral on every partial fill without exceeding the entered total.
  const scaled = (cap * WAD) / debt;
  return {
    collateralPerUnitWad:
      cap < minimum || cap >= 2n ** 128n || scaled >= 2n ** 128n
        ? 0n
        : cap === minimum
          ? perUnit
          : scaled,
    maxCollateral: formatUnits(cap, deployment.collateralDecimals),
  };
}
