import type { ReactNode } from "react";
import type { BlueMarket } from "./market-catalog";
import type { Deployment } from "./market";

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

function priceLabel(value: number | null | undefined) {
  return value != null && Number.isFinite(value) && value > 0
    ? usd.format(value)
    : usd.format(0);
}

export function MarketParameters({
  selected,
  deployment,
  loading,
  children,
}: {
  selected?: BlueMarket;
  deployment?: Deployment;
  loading: boolean;
  children?: ReactNode;
}) {
  const values = [
    { label: "LLTV", value: selected?.lltv ?? "0.00%" },
    {
      label: `${selected?.loan.symbol ?? deployment?.loanSymbol ?? "Loan"} Price`,
      value: priceLabel(selected?.loan.price?.usd),
    },
    {
      label: `${selected?.collateral.symbol ?? deployment?.collateralSymbol ?? "Collateral"} Price`,
      value: priceLabel(selected?.collateral.price?.usd),
    },
  ];
  return (
    <dl
      className="market-metrics market-parameters"
      aria-label="Market parameters"
    >
      {values.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{loading ? <span className="market-placeholder" /> : value}</dd>
        </div>
      ))}
      {children}
    </dl>
  );
}
