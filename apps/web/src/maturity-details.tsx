import { type Deployment, type Side, display } from "./market";
import type { quoteEstimate } from "./quote-estimate";

export function MaturityDetails({
  side,
  deployment,
  estimate,
  totalOnly = false,
}: {
  totalOnly?: boolean;
  side: Side;
  deployment: Pick<Deployment, "loanDecimals" | "loanSymbol">;
  estimate: ReturnType<typeof quoteEstimate>;
}) {
  const money = (value: bigint | undefined) =>
    value === undefined
      ? "—"
      : `${display(value, deployment.loanDecimals, true)} ${deployment.loanSymbol}`;
  return (
    <>
      {!totalOnly && (
        <>
          <div>
            <dt>Principal amount</dt>
            <dd>{money(estimate?.principal)}</dd>
          </div>
          <div>
            <dt>
              {side === "borrow" ? "Interest payable" : "Interest earned"}
            </dt>
            <dd>{money(estimate?.interest)}</dd>
          </div>
          <div>
            <dt>
              {side === "borrow" ? "Cost at maturity" : "ROI at maturity"}
            </dt>
            <dd>{estimate ? `${estimate.roi.toFixed(2)}%` : "—"}</dd>
          </div>
        </>
      )}
      <div>
        <dt>
          {side === "borrow" ? "Repay at maturity" : "Receive at maturity"}
        </dt>
        <dd>{money(estimate?.total)}</dd>
      </div>
    </>
  );
}
