import {
  aprLabel,
  formatTokenUnits,
  type Deployment,
  type QuoteAction,
  maturityDate,
  networkName,
  type QuoteRow,
  rollingMaturity,
} from "./market";

export function quoteCancellationDetails(
  row: QuoteRow,
  deployment: Deployment,
  operation: Exclude<QuoteAction, "withdraw-blue"> = "cancel",
) {
  const { loanDecimals, loanSymbol, collateralSymbol, network } = deployment;
  const loanAmount = (raw: string) => formatTokenUnits(raw, loanDecimals);
  const amounts = [];
  if (row.maxAssets !== undefined)
    amounts.push(`${loanAmount(row.maxAssets)} ${loanSymbol} signed`);
  if (row.consumed !== undefined && row.status !== "cancelled")
    amounts.push(`${loanAmount(row.consumed)} ${loanSymbol} filled`);

  const summary = [
    {
      label: "Market",
      value: `${loanSymbol} / ${collateralSymbol} · ${networkName(network)}`,
    },
    {
      label: "Fixed APR",
      value: row.indicatedAprWad === null ? "Unavailable" : `${aprLabel(row)}%`,
    },
    { label: "Maturity", value: rollingMaturity(row.tenor) },
    { label: "Quote expiry", value: maturityDate(Number(row.expiry), true) },
  ];
  if (amounts.length)
    summary.unshift({ label: "Order size", value: amounts.join(" · ") });

  const warningDetail =
    operation === "cancel-and-withdraw"
      ? "Confirm cancellation, then confirm a separate withdrawal of the full Blue deposit to your wallet. Withdrawal requires available Blue liquidity and no other open quotes using this deposit."
      : row.fundingSource === "blue"
        ? "Unused funds stay in Morpho Blue until you withdraw them. You can reuse the available balance for a new Blue-funded quote."
        : undefined;
  const warning =
    "This closes the remaining quote capacity. Existing positions follow their original terms.";

  return {
    hero: {
      label: `${row.buy ? "Lend bid" : "Borrow ask"} · Remaining`,
      amount: loanAmount(row.remaining),
      symbol: loanSymbol,
    },
    summary,
    warning:
      row.fundingSource === "escrow" && !warningDetail
        ? `${warning} Unused locked collateral returns to your wallet.`
        : warning,
    warningDetail,
  };
}
