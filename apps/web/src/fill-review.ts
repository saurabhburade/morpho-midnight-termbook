import { sameLendSource } from "./blue-funding";
import type { Address } from "viem";
import type { FillInput } from "./market-view";
import { type Book, type Deployment, type QuoteRow, request } from "./market";

export type FillReview = {
  snapshot: Book["snapshot"];
  collateralPricing?: Book["collateralPricing"];
  checked: QuoteRow[];
  match: { row: QuoteRow; units: string; assets: string } | null;
};

export async function validateFill(
  deployment: Deployment,
  taker: Address,
  input: FillInput,
) {
  const params = new URLSearchParams({
    deployment: deployment.id,
    taker,
    id: input.row.id,
    units: input.units.toString(),
    assets: input.assets.toString(),
  });
  const result = await request<FillReview>(`/fill-review?${params}`);
  if (result.snapshot.stale)
    throw new Error("Refresh the Loan Book before continuing.");
  const match = result.match;
  return {
    ...result,
    input: match
      ? {
          ...input,
          row: match.row,
          units: BigInt(match.units),
          assets: BigInt(match.assets),
          collateral: input.collateral,
        }
      : null,
  };
}

// Any changed settlement terms must be reviewed before a wallet transaction.
export function fillTermsChanged(previous: FillInput, next: FillInput) {
  return (
    previous.row.id !== next.row.id ||
    previous.units !== next.units ||
    previous.assets !== next.assets ||
    previous.collateral !== next.collateral ||
    previous.row.tick !== next.row.tick ||
    previous.row.tenor !== next.row.tenor ||
    !sameLendSource(
      previous.source ?? { type: "wallet" },
      next.source ?? { type: "wallet" },
    )
  );
}
