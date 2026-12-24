import { formatUnits } from "viem";
import { borrowLltv, collateralForDebt, maxBorrowBps } from "./borrow-health";
import { ceilDiv } from "../../../packages/sdk/src/math.ts";
import type { Book, Deployment, QuoteDraft } from "./market";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import { amount, DAY } from "./market";

export function quoteEstimate(
  cap: string,
  apr: string,
  tenor: number,
  decimals: number,
) {
  const principal = amount(cap, decimals);
  if (
    principal <= 0n ||
    !/^\d+(\.\d{1,8})?$/.test(apr) ||
    !Number.isSafeInteger(tenor) ||
    tenor <= 0
  )
    return null;

  const termRate = (amount(apr, 16) * BigInt(tenor)) / BigInt(365 * DAY);
  const interest = (principal * termRate) / WAD;
  return {
    principal,
    interest,
    total: principal + interest,
    roi: Number(termRate) / 1e16,
  };
}

export function marketBorrowEstimate(principal: bigint, total: bigint) {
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
  draft: QuoteDraft,
  tenor: number,
  deployment: Pick<Deployment, "loanDecimals" | "collateralDecimals">,
  book: Book | null,
  collateral?: string,
) {
  const estimate = quoteEstimate(
    draft.cap ?? "",
    draft.apr ?? "",
    tenor,
    deployment.loanDecimals,
  );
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
