import { ArrowRight } from "lucide-react";
import { formatUnits } from "viem";
import type { Holding } from "./account-view";
import { borrowHealthFactor, getHealthFactorColor } from "./borrow-health";
import { TokenAmount } from "@/components/detail-tooltip";
import { type Book, type Deployment, formatHealth } from "./market";
import { type PositionAction, projectedPosition } from "./position-action";

export function PositionPreview({
  holding,
  operation,
  assets,
  invalid,
  deployment,
  book,
}: {
  holding: Holding;
  operation: PositionAction;
  assets: bigint;
  invalid: boolean;
  deployment: Deployment;
  book: Book | null;
}) {
  const next = projectedPosition(holding, operation, assets);
  const changed = assets > 0n || operation === "withdraw";
  const currentHealth = borrowHealthFactor(
    holding.debt,
    holding.collateral,
    book,
  );
  const nextHealth = borrowHealthFactor(next.debt, next.collateral, book);
  const healthLabel = (debt: bigint, health: number | null) =>
    debt === 0n
      ? "No debt"
      : health === null
        ? "Unavailable"
        : formatHealth(health);
  const rows = [
    {
      label: "Total collateral",
      symbol: deployment.collateralSymbol,
      before: formatUnits(holding.collateral, deployment.collateralDecimals),
      after: formatUnits(next.collateral, deployment.collateralDecimals),
    },
    {
      label: "Loan amount",
      symbol: deployment.loanSymbol,
      before: formatUnits(holding.debt, deployment.loanDecimals),
      after: formatUnits(next.debt, deployment.loanDecimals),
    },
    {
      label: "Health factor",
      before: healthLabel(holding.debt, currentHealth),
      after: healthLabel(next.debt, nextHealth),
      beforeColor: getHealthFactorColor(currentHealth),
      afterColor: getHealthFactorColor(nextHealth),
    },
  ];
  const label = (value: string, symbol?: string) =>
    symbol ? <TokenAmount exact={value} symbol={symbol} /> : value;
  return (
    <section className="position-preview" aria-label="Position preview">
      <div className="position-preview-heading">
        <h3>Position overview</h3>
        {changed && !invalid ? <span>After this change</span> : null}
      </div>
      <dl aria-live="polite" aria-atomic="true">
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>
              <span className={row.beforeColor}>
                {label(row.before, row.symbol)}
              </span>
              {(changed && row.before !== row.after) || invalid ? (
                <>
                  <ArrowRight size={12} aria-hidden="true" />
                  <span className="sr-only">to</span>
                  <strong className={invalid ? undefined : row.afterColor}>
                    {invalid ? "—" : label(row.after, row.symbol)}
                  </strong>
                </>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
      {changed &&
      !invalid &&
      next.debt > 0n &&
      nextHealth !== null &&
      nextHealth < 1 ? (
        <p className="position-preview-warning" role="alert">
          This change would leave your position below the liquidation threshold.
        </p>
      ) : null}
    </section>
  );
}
