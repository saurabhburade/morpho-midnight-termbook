import { LendRateRow } from "./lend-rate-comparison";
import { useBorrowFunding } from "./borrow-funding";
import { type ReactNode, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { formatUnits, type Address } from "viem";
import { LendSourcePicker, useLendSource } from "./lend-source";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Token } from "./token";
import {
  type Book,
  amount,
  bookValue,
  type Deployment,
  type QuoteDraft,
  type Side,
  quoteExpiryHours,
  validQuoteExpiry,
  uid,
} from "./market";
import { MaturityDetails } from "./maturity-details";
import {
  MIN_BORROW_HEALTH_FACTOR,
  borrowHealthFactor,
  getHealthFactorColor,
} from "./borrow-health";
import { collateralDraft, quoteEstimate } from "./quote-estimate";
import { TicketAmount } from "./order-ticket";

export function LimitTicket({
  side,
  book,
  loanBalance,
  account,
  blueMarket,
  deployment,
  tenor,
  tenorControl,
  busy,
  onCreate,
}: {
  side: Side;
  book: Book | null;
  collateralBalance?: bigint;
  loanBalance?: bigint;
  account: Address | null;
  blueMarket: string;
  deployment: Deployment;
  tenor: number;
  tenorControl: ReactNode;
  busy: string;
  onCreate: (draft: QuoteDraft) => void;
}) {
  const reducedMotion = useReducedMotion();
  const [newSalt] = useState(uid);
  const funding = useLendSource({
    deployment,
    account,
    blueMarket,
    tenor,
    balance: loanBalance,
    enabled: side === "lend",
    refreshKey: book?.snapshot.blockNumber,
    newSalt,
    depositWalletToBlue: true,
  });
  const salt =
    funding.source === "wallet" ? newSalt : (funding.salt ?? newSalt);
  const quotable = funding.available;
  const fundingReady = !account || (funding.ready && !!funding.selection);
  const [cap, setCap] = useState("10,000");
  const [apr, setApr] = useState("5.25");
  const [expiry, setExpiry] = useState("24");
  const [customExpiry, setCustomExpiry] = useState("24");
  const hours = quoteExpiryHours(
    side === "lend",
    Number(expiry === "custom" ? customExpiry : expiry),
  );
  const estimate = quoteEstimate(cap, apr, tenor, deployment.loanDecimals);
  const normalizedCap = cap.replaceAll(",", "");
  const [wholeCap, fractionalCap = ""] = normalizedCap.split(".");
  const amountTooSmall =
    /^\d+(\.\d+)?$/.test(normalizedCap) &&
    /[1-9]/.test(normalizedCap) &&
    !/[1-9]/.test(wholeCap + fractionalCap.slice(0, deployment.loanDecimals));
  const supported = deployment.tenors.includes(tenor);
  const [customCollateral, setCustomCollateral] = useState<string>();
  const borrowing = side === "borrow";
  const borrowFunding = useBorrowFunding(
    deployment,
    account,
    side === "borrow",
  );
  const collateralBalance = borrowFunding.data
    ? BigInt(borrowFunding.data.availableToQuote)
    : undefined;
  const maxCollateral =
    collateralBalance === undefined
      ? undefined
      : formatUnits(collateralBalance, deployment.collateralDecimals);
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
      health >= MIN_BORROW_HEALTH_FACTOR &&
      collateralDraft({ cap, apr }, tenor, deployment, book, collateral)
        .collateralPerUnitWad > 0n);
  const collateralFundingWarning =
    side === "borrow" && account
      ? !borrowFunding.data || borrowFunding.error
        ? "Collateral funding unavailable. Wait for balances or refresh."
        : amount(collateral, deployment.collateralDecimals) >
            BigInt(borrowFunding.data.availableToQuote)
          ? `Insufficient unreserved ${deployment.collateralSymbol} collateral for this borrow quote.`
          : null
      : null;
  const exceedsFunding =
    side === "lend" &&
    quotable !== undefined &&
    amount(cap, deployment.loanDecimals) > quotable;
  const valid =
    (side === "borrow" || (fundingReady && !exceedsFunding)) &&
    supported &&
    estimate !== null &&
    validQuoteExpiry(hours) &&
    collateralValid &&
    !collateralFundingWarning;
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
            ...(!borrowing
              ? { salt, funding: funding.source, blueMarket }
              : {}),
            ...(borrowing
              ? { maxWeth: collateral, lockCollateral: false }
              : {}),
          });
      }}
    >
      {!borrowing && (
        <div id="limit-funding-balances">
          <LendSourcePicker
            funding={funding}
            deployment={deployment}
            busy={!!busy}
          />
        </div>
      )}
      <TicketAmount
        id="limit-cap"
        label="Amount"
        symbol={deployment.loanSymbol}
        chainId={deployment.canonicalChainId}
        address={deployment.loanToken}
        value={cap}
        onChange={setCap}
        disabled={!!busy}
        invalid={amountTooSmall || exceedsFunding}
        describedBy={
          [
            !borrowing && "limit-funding-balances",
            (amountTooSmall || exceedsFunding) && "limit-amount-error",
          ]
            .filter(Boolean)
            .join(" ") || undefined
        }
      />
      <Field>
        <FieldLabel htmlFor="limit-apr">Limit APR (%)</FieldLabel>
        <Input
          id="limit-apr"
          inputMode="decimal"
          autoComplete="off"
          value={apr}
          onChange={(event) => {
            const value = event.target.value;
            if (/^\d*(\.\d{0,2})?$/.test(value)) setApr(value);
          }}
          onBlur={() => {
            if (/\d/.test(apr)) setApr(Number(apr).toFixed(2));
          }}
          disabled={!!busy}
          required
        />
      </Field>
      {borrowing && (
        <Field>
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <FieldLabel htmlFor="limit-collateral">Collateral</FieldLabel>
            {collateralBalance !== undefined && (
              <button
                type="button"
                className="-my-1 min-h-7 cursor-pointer text-xs font-medium tabular-nums hover:underline disabled:cursor-default disabled:opacity-50"
                aria-label={`Use maximum collateral balance of ${maxCollateral} ${deployment.collateralSymbol}`}
                title={`${maxCollateral} ${deployment.collateralSymbol}`}
                disabled={!!busy || collateralBalance === 0n}
                onClick={() => setCustomCollateral(maxCollateral)}
              >
                Balance:{" "}
                {bookValue(collateralBalance, deployment.collateralDecimals)}
              </button>
            )}
          </div>
          <InputGroup className="amount-input" variant="amount">
            <InputGroupInput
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
            <InputGroupAddon align="inline-end">
              <Token
                symbol={deployment.collateralSymbol}
                chainId={deployment.canonicalChainId}
                address={deployment.wrappedCollateral}
                size="sm"
              />
              <span>{deployment.collateralSymbol}</span>
            </InputGroupAddon>
          </InputGroup>
          {collateralFundingWarning && !busy && (
            <div role="alert" className="text-sm text-destructive">
              {collateralFundingWarning}
            </div>
          )}
          {estimate && !collateralValid && !busy && (
            <div role="alert" className="text-sm text-destructive">
              {suggested?.maxWeth
                ? `Minimum ${suggested.maxWeth} ${deployment.collateralSymbol} for a health factor of ${MIN_BORROW_HEALTH_FACTOR}. Use up to ${deployment.collateralDecimals} decimal places.`
                : "Collateral estimate unavailable. Refresh the Loan Book."}
            </div>
          )}
        </Field>
      )}
      {tenorControl}
      {!borrowing && (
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
      )}
      {!borrowing && expiry === "custom" ? (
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
                  {health?.toFixed(2) ?? "0.00"}
                </output>
              </dd>
            </div>
          )}
          {!borrowing && (
            <LendRateRow
              deployment={deployment}
              marketId={blueMarket}
              payment={estimate?.principal ?? 0n}
              total={estimate?.total ?? 0n}
              tenor={tenor}
              indicative
            />
          )}
        </dl>
      </div>
      <div className="flex flex-col">
        <AnimatePresence initial={false}>
          {(amountTooSmall || exceedsFunding) && (
            <motion.div
              key="funding-alert"
              initial={{
                height: 0,
                opacity: 0,
                filter: reducedMotion ? "blur(0px)" : "blur(4px)",
              }}
              animate={{ height: "auto", opacity: 1, filter: "blur(0px)" }}
              exit={{
                height: 0,
                opacity: 0,
                filter: reducedMotion ? "blur(0px)" : "blur(4px)",
              }}
              transition={{
                duration: reducedMotion ? 0 : 0.18,
                ease: "easeOut",
              }}
              className="overflow-hidden"
            >
              <div className="pb-3.5">
                <div
                  id="limit-amount-error"
                  role="alert"
                  className="rounded-xl border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                >
                  {amountTooSmall
                    ? `Amount is too small. Enter at least ${formatUnits(1n, deployment.loanDecimals)} ${deployment.loanSymbol}.`
                    : "Amount exceeds the selected source’s available funds. Reduce the amount or choose another source."}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <Button
          type="submit"
          className="ticket-cta"
          disabled={!valid || !!busy}
        >
          {supported ? "Review quote" : "Preview only on this fork"}
        </Button>
      </div>
    </form>
  );
}
