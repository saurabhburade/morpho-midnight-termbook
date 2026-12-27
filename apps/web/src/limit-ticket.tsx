import { LendRateRow } from "./lend-rate-comparison";
import { useBorrowFunding } from "./borrow-funding";
import { type ReactNode, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { formatUnits, type Address } from "viem";
import { LendSourcePicker, useLendSource } from "./lend-source";
import { InlineNotice } from "@/components/inline-notice";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon } from "@/components/ui/input-group";
import { Token } from "./token";
import {
  type Book,
  amount,
  formatTokenAmount,
  formatHealth,
  type Deployment,
  type QuoteDraft,
  type Side,
  quoteExpiryHours,
  validQuoteExpiry,
  uid,
} from "./market";
import { MaturityDetails } from "./maturity-details";
import { rateLabel } from "./book-depth";
import {
  MIN_BORROW_HEALTH_FACTOR,
  borrowHealthFactor,
  getHealthFactorColor,
} from "./borrow-health";
import { collateralDraft, limitQuoteTerms } from "./quote-estimate";
import { usesExactApr } from "../../../packages/sdk/src/quote.ts";
import { TokenAmount } from "@/components/detail-tooltip";
import { AmountInput, TicketAmount } from "./order-ticket";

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
  onConnect,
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
  onConnect: () => void;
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
    newSalt,
    depositWalletToBlue: true,
  });
  const salt =
    funding.source === "wallet" ? newSalt : (funding.salt ?? newSalt);
  const quotable = funding.available;
  const fundingReady = !account || (funding.ready && !!funding.selection);
  const [cap, setCap] = useState("");
  const [apr, setApr] = useState("5.25");
  const [expiry, setExpiry] = useState("24");
  const [customExpiry, setCustomExpiry] = useState("24");
  const hours = quoteExpiryHours(
    side === "lend",
    Number(expiry === "custom" ? customExpiry : expiry),
  );
  const borrowing = side === "borrow";
  const exactApr = usesExactApr(
    deployment.chainId,
    deployment.supportsExactApr,
  );
  const pricingReady = !!book?.tickSpacing && !book.snapshot.stale;
  const terms = limitQuoteTerms(
    { cap, apr, buy: !borrowing },
    tenor,
    deployment.loanDecimals,
    book,
    deployment.chainId,
    deployment.supportsExactApr,
  );
  const estimate = terms?.estimate ?? null;
  const normalizedCap = cap.replaceAll(",", "");
  const [wholeCap, fractionalCap = ""] = normalizedCap.split(".");
  const amountTooSmall =
    /^\d+(\.\d+)?$/.test(normalizedCap) &&
    /[1-9]/.test(normalizedCap) &&
    !/[1-9]/.test(wholeCap + fractionalCap.slice(0, deployment.loanDecimals));
  const supported = deployment.tenors.includes(tenor);
  const [customCollateral, setCustomCollateral] = useState<string>();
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
    ? collateralDraft(estimate, deployment, book)
    : null;
  const collateral = customCollateral ?? suggested?.maxCollateral ?? "";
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
      collateralDraft(estimate, deployment, book, collateral)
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
  const showCollateralFundingWarning = !!collateralFundingWarning && !busy;
  const showCollateralHealthError = !!estimate && !collateralValid && !busy;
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
        if (!account && deployment.chainId === 8453) return onConnect();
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
              ? { maxCollateral: collateral, lockCollateral: false }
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
        <FieldLabel htmlFor="limit-apr">
          {borrowing ? "Maximum APR (%)" : "Minimum APR (%)"}
        </FieldLabel>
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
        {supported && !pricingReady && (
          <InlineNotice>
            Refresh the Loan Book to load quote pricing.
          </InlineNotice>
        )}
        {pricingReady && /^\d+(\.\d{1,2})?$/.test(apr) && !terms && (
          <InlineNotice>
            {exactApr
              ? book?.zeroFees === false
                ? "Exact APR requires zero settlement and continuous fees."
                : "Enter an APR from 0.00% to 327.67%."
              : "This APR is outside the available price grid."}
          </InlineNotice>
        )}
      </Field>
      {borrowing && (
        <Field
          data-invalid={
            showCollateralFundingWarning ||
            showCollateralHealthError ||
            undefined
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <FieldLabel htmlFor="limit-collateral">Collateral</FieldLabel>
            {maxCollateral !== undefined && (
              <button
                type="button"
                className="-my-1 min-h-7 cursor-pointer text-label font-medium tabular-nums hover:underline disabled:cursor-default disabled:opacity-50"
                aria-label={`Use maximum collateral balance of ${maxCollateral} ${deployment.collateralSymbol}`}
                title={`${maxCollateral} ${deployment.collateralSymbol}`}
                disabled={!!busy || collateralBalance === 0n}
                onClick={() => setCustomCollateral(maxCollateral)}
              >
                Balance: {formatTokenAmount(maxCollateral)}
              </button>
            )}
          </div>
          <InputGroup className="amount-input" variant="amount">
            <AmountInput
              id="limit-collateral"
              value={collateral}
              onChange={setCustomCollateral}
              disabled={!!busy}
              aria-invalid={
                showCollateralFundingWarning || showCollateralHealthError
              }
              aria-describedby={[
                "limit-health",
                showCollateralFundingWarning &&
                  "limit-collateral-funding-error",
                showCollateralHealthError && "limit-collateral-health-error",
              ]
                .filter(Boolean)
                .join(" ")}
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
          {showCollateralFundingWarning && (
            <InlineNotice id="limit-collateral-funding-error" tone="error">
              {collateralFundingWarning}
            </InlineNotice>
          )}
          {showCollateralHealthError && (
            <InlineNotice id="limit-collateral-health-error" tone="error">
              {suggested?.maxCollateral ? (
                <>
                  Minimum{" "}
                  <TokenAmount
                    exact={suggested.maxCollateral}
                    symbol={deployment.collateralSymbol}
                  />{" "}
                  for a health factor of {MIN_BORROW_HEALTH_FACTOR}. Use up to{" "}
                  {deployment.collateralDecimals} decimal places.
                </>
              ) : (
                "Collateral estimate unavailable. Refresh the Loan Book."
              )}
            </InlineNotice>
          )}
        </Field>
      )}
      <div className="flex flex-col gap-1">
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
      </div>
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
                  {health === null ? "0.00" : formatHealth(health)}
                </output>
              </dd>
            </div>
          )}
          {!borrowing && terms ? (
            <LendRateRow
              deployment={deployment}
              marketId={blueMarket}
              payment={estimate?.principal ?? 0n}
              total={estimate?.total ?? 0n}
              tenor={tenor}
              fixedApr={terms.apr}
            />
          ) : (
            <div>
              <dt>Fixed APR</dt>
              <dd>{terms ? rateLabel(terms.apr) : "—"}</dd>
            </div>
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
                <InlineNotice id="limit-amount-error" tone="error">
                  {amountTooSmall
                    ? `Amount is too small. Enter at least ${formatUnits(1n, deployment.loanDecimals)} ${deployment.loanSymbol}.`
                    : "Amount exceeds the selected source’s available funds. Reduce the amount or choose another source."}
                </InlineNotice>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <Button
          type="submit"
          className="ticket-cta"
          disabled={
            (!valid && !!(account || deployment.chainId !== 8453)) || !!busy
          }
        >
          {!account && deployment.chainId === 8453
            ? "Connect wallet"
            : supported
              ? "Review quote"
              : "Preview only on this fork"}
        </Button>
      </div>
    </form>
  );
}
