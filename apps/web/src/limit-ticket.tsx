import { type ReactNode, useState } from "react";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  type Book,
  amount,
  type Deployment,
  type QuoteDraft,
  type Side,
  validQuoteExpiry,
} from "./market";
import { MaturityDetails } from "./maturity-details";
import { borrowHealthFactor, getHealthFactorColor } from "./borrow-health";
import { collateralDraft, quoteEstimate } from "./quote-estimate";

export function LimitTicket({
  side,
  book,
  deployment,
  tenor,
  tenorControl,
  busy,
  onCreate,
}: {
  side: Side;
  book: Book | null;
  deployment: Deployment;
  tenor: number;
  tenorControl: ReactNode;
  busy: string;
  onCreate: (draft: QuoteDraft) => void;
}) {
  const [cap, setCap] = useState("10,000");
  const [apr, setApr] = useState("5.25");
  const [expiry, setExpiry] = useState("24");
  const [customExpiry, setCustomExpiry] = useState("24");
  const hours = Number(expiry === "custom" ? customExpiry : expiry);
  const estimate = quoteEstimate(cap, apr, tenor, deployment.loanDecimals);
  const supported = deployment.tenors.includes(tenor);
  const [customCollateral, setCustomCollateral] = useState<string>();
  const borrowing = side === "borrow";
  const suggested = borrowing
    ? collateralDraft({ cap, apr }, tenor, deployment, book)
    : null;
  const collateral = customCollateral ?? suggested?.maxWeth ?? "";
  const health =
    borrowing && estimate && collateral
      ? borrowHealthFactor(
          estimate.total,
          amount(collateral, deployment.collateralDecimals),
          book,
        )
      : null;
  const collateralValid =
    !borrowing ||
    (health !== null &&
      health >= 1.05 &&
      collateralDraft({ cap, apr }, tenor, deployment, book, collateral)
        .collateralPerUnitWad > 0n);
  const valid =
    supported &&
    estimate !== null &&
    validQuoteExpiry(hours) &&
    collateralValid;
  return (
    <form
      className="panel ticket limit-ticket"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !busy)
          onCreate({
            buy: !borrowing,
            cap,
            apr,
            hours,
            ...(borrowing ? { maxWeth: collateral } : {}),
          });
      }}
    >
      <Field>
        <FieldLabel htmlFor="limit-apr">Limit APR (%)</FieldLabel>
        <Input
          id="limit-apr"
          inputMode="decimal"
          autoComplete="off"
          value={apr}
          onChange={(event) => setApr(event.target.value)}
          disabled={!!busy}
          required
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="limit-cap">
          Amount ({deployment.loanSymbol})
        </FieldLabel>
        <Input
          id="limit-cap"
          inputMode="decimal"
          autoComplete="off"
          value={cap}
          onChange={(event) => setCap(event.target.value)}
          disabled={!!busy}
          required
        />
      </Field>
      {borrowing && (
        <Field>
          <FieldLabel htmlFor="limit-collateral">
            Collateral ({deployment.collateralSymbol})
          </FieldLabel>
          <Input
            id="limit-collateral"
            inputMode="decimal"
            autoComplete="off"
            value={collateral}
            onChange={(event) => {
              const value = event.target.value;
              if (/^\d*(\.\d*)?$/.test(value)) setCustomCollateral(value);
            }}
            disabled={!!busy}
            aria-invalid={!!estimate && !collateralValid}
            aria-describedby="limit-health"
            required
          />
          {estimate && !collateralValid && !busy && (
            <div role="alert" className="text-sm text-destructive">
              {suggested?.maxWeth
                ? `Minimum ${suggested.maxWeth} ${deployment.collateralSymbol} for a health factor of 1.05. Use up to ${deployment.collateralDecimals} decimal places.`
                : "Collateral estimate unavailable. Refresh the order book."}
            </div>
          )}
        </Field>
      )}
      {tenorControl}
      <div className="ticket-tenor">
        <span id="ticket-expiry-label">Quote Expiry</span>
        <div
          className="ticket-tenor-options"
          role="radiogroup"
          aria-labelledby="ticket-expiry-label"
        >
          {[
            { value: "24", label: "24h" },
            { value: "168", label: "7D" },
            { value: "custom", label: "Custom" },
          ].map((option) => (
            <label key={option.value}>
              <input
                type="radio"
                className="sr-only"
                name="ticket-expiry"
                value={option.value}
                checked={expiry === option.value}
                disabled={!!busy}
                onChange={() => setExpiry(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      </div>
      {expiry === "custom" ? (
        <Field>
          <FieldLabel htmlFor="limit-expiry">Quote Expiry (hours)</FieldLabel>
          <Input
            id="limit-expiry"
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            autoComplete="off"
            value={customExpiry}
            onChange={(event) => setCustomExpiry(event.target.value)}
            disabled={!!busy}
            required
          />
        </Field>
      ) : null}
      <div className="limit-quote-details">
        <dl className="ticket-summary" aria-label="Quote details">
          <MaturityDetails
            side={side}
            deployment={deployment}
            estimate={estimate}
          />
          {borrowing && (
            <div id="limit-health">
              <dt>Est. health factor</dt>
              <dd>
                <output
                  className={getHealthFactorColor(health)}
                  htmlFor="limit-collateral limit-cap limit-apr"
                >
                  {health?.toFixed(2) ?? "—"}
                </output>
              </dd>
            </div>
          )}
        </dl>
      </div>
      <Button type="submit" className="ticket-cta" disabled={!valid || !!busy}>
        {supported ? "Review quote" : "Preview only on this fork"}
      </Button>
    </form>
  );
}
