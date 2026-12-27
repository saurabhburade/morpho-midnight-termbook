import { type Deployment, type Side, display } from "./market";
import type { maturityEstimate } from "./quote-estimate";

export function MaturityDetails({
  side,
  deployment,
  estimate,
  totalOnly = false,
}: {
  totalOnly?: boolean;
  side: Side;
  deployment: Pick<Deployment, "loanDecimals" | "loanSymbol">;
  estimate: ReturnType<typeof maturityEstimate>;
}) {
  const borrowing = side === "borrow";
  const money = (value: bigint | undefined) =>
    `${display(value ?? 0n, deployment.loanDecimals, true)} ${deployment.loanSymbol}`;
  return (
    <>
      {!totalOnly && (
        <div>
          <dt>Principal amount</dt>
          <dd>{money(estimate?.principal)}</dd>
        </div>
      )}
      {!totalOnly && borrowing && (
        <>
          <div>
            <dt>Interest payable</dt>
            <dd>{money(estimate?.interest)}</dd>
          </div>
          <div>
            <dt>Cost at maturity</dt>
            <dd>{estimate ? `${estimate.roi.toFixed(2)}%` : "0.00%"}</dd>
          </div>
        </>
      )}
      <div>
        <dt>{borrowing ? "Repay at maturity" : "Receive at maturity"}</dt>
        <dd>{money(estimate?.total)}</dd>
      </div>
    </>
  );
}
