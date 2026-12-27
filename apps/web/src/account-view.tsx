import { LendRateRow } from "./lend-rate-comparison";
import { usdLabel } from "./portfolio";
import { useBorrowFunding } from "./borrow-funding";
import {
  Check,
  Clock3,
  CircleHelp,
  Landmark,
  List,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { formatUnits, type Address, type Hex } from "viem";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { InlineNotice } from "@/components/inline-notice";
import { Card, CardHeader } from "@/components/ui/card";
import { RadioCards } from "@/components/radio-cards";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { TokenAmount } from "@/components/detail-tooltip";
import { MorphingText } from "@/components/morphing-text";
import { Input } from "@/components/ui/input";
import {
  type Book,
  type Deployment,
  type QuoteInput,
  type QuoteDraft,
  amount,
  rollingMaturity,
  display,
  formatHealth,
  formatTokenAmount,
  maturityDate,
  short,
  uid,
  validQuoteExpiry,
} from "./market";
import {
  MIN_BORROW_HEALTH_FACTOR,
  borrowHealthFactor,
  getHealthFactorColor,
} from "./borrow-health";
import { collateralDraft, limitQuoteTerms } from "./quote-estimate";
import { rateLabel } from "./book-depth";
import { LendSourcePicker, useLendSource } from "./lend-source";
import { MaturityDetails } from "./maturity-details";
import { anvilEnabled } from "./wallet-config";
import { Token } from "./token";

import type { TransactionState } from "./transaction";
import { TransactionStatus } from "./transaction-dialog";

export type Holding = {
  id: Hex;
  side: "borrow" | "lend";
  maturity: number;
  openedAt?: number | null;
  fixedApr?: number | null;
  principal?: bigint | null;
  debt: bigint;
  credit: bigint;
  collateral: bigint;
  redeemable: bigint;
};
export type Activity = {
  id: string;
  title: string;
  detail: string;
  time: number;
  hash?: Hex;
};
import type { PositionAction } from "./position-action";
export type { PositionAction } from "./position-action";

function createQuoteForm(
  initial: QuoteDraft | undefined,
  tenor: number,
): QuoteInput {
  return {
    salt: uid(),
    buy: true,
    cap: "",
    apr: "5.25",
    tenor,
    hours: 24,
    funding: "blue",
    blueMarket: "",
    collateralPerUnitWad: 0n,
    maxCollateral: "",
    lockCollateral: false,
    ...initial,
  };
}

export function QuoteDialog({
  open,
  initial,
  book,
  deployment,
  marketId,
  account,
  loanBalance,
  tenor,
  busy,
  state,
  onClose,
  onPublish,
}: {
  open: boolean;
  initial?: QuoteDraft;
  book: Book | null;
  deployment: Deployment;
  marketId?: string;
  account: Address | null;
  loanBalance?: bigint;
  collateralBalance?: bigint;
  tenor: number;
  busy: string;
  state: TransactionState;
  onClose: () => void;
  onPublish: (quote: QuoteInput) => void;
}) {
  const [escrow, setEscrow] = useState(false);
  const [draft, setDraft] = useState(() => ({
    initial,
    tenor,
    form: createQuoteForm(initial, tenor),
  }));
  // Reset the form for a new ticket without remounting the dialog shell.
  if (draft.initial !== initial || draft.tenor !== tenor) {
    setEscrow(false);
    setDraft({
      initial,
      tenor,
      form: createQuoteForm(initial, tenor),
    });
  }
  const term = deployment.tenors.includes(draft.form.tenor)
    ? draft.form.tenor
    : tenor;
  const terms = limitQuoteTerms(
    draft.form,
    term,
    deployment.loanDecimals,
    book,
    deployment.chainId,
    deployment.supportsExactApr,
  );
  const estimate = terms?.estimate ?? null;
  const form = draft.form.buy
    ? {
        ...draft.form,
        funding: draft.form.funding,
        blueMarket: marketId ?? "",
      }
    : {
        ...draft.form,
        ...collateralDraft(
          estimate,
          deployment,
          book,
          draft.form.maxCollateral,
        ),
      };
  const funding = useLendSource({
    deployment,
    account,
    blueMarket: marketId ?? "",
    tenor,
    balance: loanBalance,
    enabled: open && form.buy,
    newSalt: form.salt,
    depositWalletToBlue: true,
    initialSource: form.funding,
    initialSalt: initial?.funding === "blue" ? initial.salt : undefined,
  });
  const health =
    form.buy || !estimate
      ? null
      : borrowHealthFactor(
          estimate.total,
          amount(form.maxCollateral, deployment.collateralDecimals),
          book,
        );
  const formRef = useRef<HTMLFormElement>(null);

  const blue = form.buy && funding.source === "blue";
  const hasBlueMarket = /^0x[0-9a-f]{64}$/i.test(form.blueMarket);
  const minimum =
    form.buy ||
    (health !== null &&
      health >= MIN_BORROW_HEALTH_FACTOR &&
      form.collateralPerUnitWad > 0n &&
      amount(form.maxCollateral, deployment.collateralDecimals) > 0n);
  const borrowFunding = useBorrowFunding(deployment, account, !form.buy);
  const collateralFundingWarning =
    !form.buy && account
      ? !borrowFunding.data || borrowFunding.error
        ? "Collateral funding unavailable. Wait for balances or refresh."
        : amount(form.maxCollateral, deployment.collateralDecimals) >
            BigInt(borrowFunding.data.availableToQuote)
          ? `Insufficient unreserved ${deployment.collateralSymbol} collateral for this borrow quote.`
          : null
      : null;
  const enabled =
    estimate !== null &&
    validQuoteExpiry(form.hours) &&
    minimum &&
    !collateralFundingWarning &&
    (!form.buy || hasBlueMarket) &&
    (!form.buy ||
      (funding.ready &&
        amount(form.cap, deployment.loanDecimals) <=
          (funding.available ?? 0n) &&
        (!blue || !!funding.selection)));
  const complete = state.phase === "success" || state.phase === "unknown";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (enabled && terms && !busy && !complete)
      onPublish({
        ...form,
        tenor: term,
        reviewedTick: terms.tick,
        funding: blue ? "blue" : "wallet",
        lockCollateral: !form.buy && escrow,
        salt: blue ? (funding.salt ?? form.salt) : form.salt,
      });
  };
  return (
    <ConfirmationDialog
      open={open}
      title="Review limit order"
      description="Review the quote terms before publishing."
      className={form.buy ? "quote-dialog quote-dialog-lend" : "quote-dialog"}
      busy={!!busy}
      done={complete}
      actionDisabled={!enabled}
      confirmLabel={busy || "Publish quote"}
      onConfirm={() => formRef.current?.requestSubmit()}
      onClose={onClose}
      status={
        state.phase === "review" ? undefined : (
          <TransactionStatus state={state} chainId={deployment.chainId} />
        )
      }
    >
      <form ref={formRef} onSubmit={submit} className="quote-modal-body">
        <div className="review-hero">
          <span>{form.buy ? "Lend bid" : "Borrow ask"}</span>
          <div className="review-amount">
            <Token symbol={deployment.loanSymbol} size="lg" />
            <strong>
              <MorphingText
                text={`${formatTokenAmount(form.cap || "0")} ${deployment.loanSymbol}`}
              />
            </strong>
          </div>
        </div>
        <div className="review-summary">
          <dl className="ticket-summary">
            <div>
              <dt>{form.buy ? "Market" : "Collateral"}</dt>
              <dd>
                {form.buy ? (
                  `${deployment.loanSymbol} / ${deployment.collateralSymbol}`
                ) : form.maxCollateral ? (
                  <TokenAmount
                    exact={form.maxCollateral}
                    symbol={deployment.collateralSymbol}
                  />
                ) : (
                  "0.00"
                )}
              </dd>
            </div>
            <div>
              <dt>{form.buy ? "Minimum APR" : "Maximum APR"}</dt>
              <dd>{Number(form.apr).toFixed(2)}%</dd>
            </div>
            {form.buy && terms && state.phase === "review" ? (
              <LendRateRow
                deployment={deployment}
                marketId={marketId ?? form.blueMarket}
                payment={estimate?.principal ?? 0n}
                total={estimate?.total ?? 0n}
                tenor={term}
                fixedApr={terms.apr}
              />
            ) : (
              <div>
                <dt>Fixed APR</dt>
                <dd>{terms ? rateLabel(terms.apr) : "—"}</dd>
              </div>
            )}
            <div>
              <dt>Maturity</dt>
              <dd>{rollingMaturity(term)}</dd>
            </div>
            <div>
              <dt>Quote Expiry</dt>
              <dd>{form.hours === 168 ? "7 days" : `${form.hours} hours`}</dd>
            </div>
            <MaturityDetails
              totalOnly
              side={form.buy ? "lend" : "borrow"}
              deployment={deployment}
              estimate={estimate}
            />
            {!form.buy && (
              <div>
                <dt>Est. health factor</dt>
                <dd>
                  <output className={getHealthFactorColor(health)}>
                    {health === null ? "0.00" : formatHealth(health)}
                  </output>
                </dd>
              </div>
            )}
          </dl>
        </div>
        {form.buy && state.phase === "review" && (
          <div className="lend-source-review px-6 pb-4 pt-0">
            <LendSourcePicker
              funding={funding}
              deployment={deployment}
              busy={!!busy}
            />
          </div>
        )}
        {deployment.chainId === 8453 &&
          state.phase === "review" &&
          !form.buy && (
            <>
              <div className="px-6 pb-3">
                <RadioCards
                  label="Collateral Lock"
                  options={[
                    { value: "lock", label: "Lock collateral" },
                    { value: "pull", label: "Pull via approval" },
                  ]}
                  value={escrow ? "lock" : "pull"}
                  disabled={!!busy}
                  onChange={(value) => setEscrow(value === "lock")}
                />
              </div>
              <InlineNotice>
                {escrow
                  ? "Collateral is locked before you sign. Cancel a published quote in My quotes to recover unused collateral. If publication fails, the collateral stays in escrow."
                  : "Collateral stays in your wallet until a fill. TermProduct pulls the required collateral using your token approval."}
              </InlineNotice>
            </>
          )}
        {collateralFundingWarning && state.phase === "review" && (
          <InlineNotice>{collateralFundingWarning}</InlineNotice>
        )}
        {form.buy &&
          state.phase === "review" &&
          funding.ready &&
          amount(form.cap, deployment.loanDecimals) >
            (funding.available ?? 0n) && (
            <InlineNotice>
              Amount exceeds the selected source’s available funds.
            </InlineNotice>
          )}
        {!terms ? (
          <InlineNotice>
            Quote pricing unavailable. Refresh the Loan Book and review again.
          </InlineNotice>
        ) : form.buy && !hasBlueMarket ? (
          <InlineNotice>
            Select a market from the market picker before publishing.
          </InlineNotice>
        ) : !minimum ? (
          <InlineNotice>
            Return to the order and check collateral. A current price and a
            minimum health factor of {MIN_BORROW_HEALTH_FACTOR} are required.
          </InlineNotice>
        ) : null}
        {(anvilEnabled || form.buy || deployment.chainId === 8453) &&
        state.phase === "review" ? (
          <InlineNotice>
            {blue
              ? "This quote uses unreserved funds from your Blue deposit. "
              : form.buy
                ? "Your wallet funds will be deposited into the selected Blue market and earn variable interest until filled. Deposit rounding may make the order amount slightly smaller. Confirm the deposit, then sign the quote. If signing or publishing fails, the confirmed deposit stays in Blue; retry this order to reuse it. Cancelling or expiry leaves unused funds in Blue until you withdraw them. "
                : null}
            {deployment.chainId === 8453
              ? "Your signature allows anyone to fill the quote on Base while valid. Midnight authorization persists after cancellation. "
              : null}
            {anvilEnabled && deployment.chainId !== 8453
              ? "Compatible orders can fill immediately. The remainder stays open until filled, cancelled or expired."
              : null}
          </InlineNotice>
        ) : null}
      </form>
    </ConfirmationDialog>
  );
}

export function PositionRow({
  loanUsd,
  collateralUsd,
  deployment,
  position,
  busy,
  onAction,
  health,
  showMarket = false,
}: {
  deployment: Deployment;
  position: Holding;
  busy: string;
  onAction: (id: Hex, operation: PositionAction) => void;
  showMarket?: boolean;
  health?: number | null;
  loanUsd?: number | null;
  collateralUsd?: number | null;
}) {
  return (
    <article className={showMarket ? "holding portfolio-position" : "holding"}>
      <div className="holding-main">
        <Token symbol={deployment.loanSymbol} />
        <div>
          <h3>
            {position.side === "borrow" ? "Borrowed" : "Lent"}{" "}
            {deployment.loanSymbol}
          </h3>
          <p>
            {showMarket
              ? `${deployment.loanSymbol} / ${deployment.collateralSymbol}`
              : ""}
            {!showMarket && short(position.id)}
          </p>
        </div>
      </div>
      <div className="holding-metric">
        <span>
          {position.side === "borrow" ? "Total loan amount" : "Lender credit"}
        </span>
        <strong>
          {display(
            position.debt || position.credit,
            deployment.loanDecimals,
            true,
          )}{" "}
          {deployment.loanSymbol}
        </strong>
        {showMarket && <p>{usdLabel(loanUsd ?? null)}</p>}
      </div>
      <div className="holding-metric">
        <span>Maturity</span>
        <strong>{maturityDate(position.maturity)}</strong>
      </div>
      <div className="holding-metric">
        <span>
          {showMarket
            ? "Collateral"
            : position.side === "borrow"
              ? `${deployment.collateralSymbol} collateral`
              : "Redeemable"}
        </span>
        <strong>
          {position.side === "borrow" ? (
            <TokenAmount
              exact={formatUnits(
                position.collateral,
                deployment.collateralDecimals,
              )}
              symbol={deployment.collateralSymbol}
            />
          ) : showMarket ? (
            "0.00"
          ) : (
            `${display(position.redeemable, deployment.loanDecimals, true)} ${deployment.loanSymbol}`
          )}
        </strong>
        {showMarket && position.side === "borrow" && (
          <p>{usdLabel(collateralUsd ?? null)}</p>
        )}
      </div>
      {showMarket && (
        <div className="holding-metric">
          <span>Health factor</span>
          <strong
            className={getHealthFactorColor(
              position.side === "borrow" ? (health ?? null) : null,
            )}
          >
            {position.side === "borrow" &&
            health !== null &&
            health !== undefined
              ? formatHealth(health)
              : "0.00"}
          </strong>
        </div>
      )}
      <div className="holding-actions flex flex-wrap gap-2">
        {position.side === "borrow" ? (
          <Button
            variant="outline"
            disabled={!!busy}
            onClick={() => onAction(position.id, "add-collateral")}
          >
            Manage
          </Button>
        ) : (
          <Button
            variant="outline"
            disabled={!!busy || !position.redeemable}
            onClick={() => onAction(position.id, "redeem")}
          >
            Redeem
          </Button>
        )}
      </div>
    </article>
  );
}

export function PositionsView({
  deployment,
  positions,
  connected,
  busy,
  loading,
  error,
  onRefresh,
  onConnect,
  onLookup,
  onAction,
}: {
  deployment: Deployment;
  positions: Holding[];
  connected: boolean;
  busy: string;
  loading: boolean;
  error?: string;
  onRefresh: () => void;
  onConnect: () => void;
  onLookup: (value: string) => void;
  onAction: (id: Hex, operation: PositionAction) => void;
}) {
  const [marketId, setMarketId] = useState("");
  return (
    <>
      <div className="page-heading positions-heading">
        <div>
          <h1>My positions</h1>
          <p>
            Track outstanding debt, lender credit, and collateral by maturity.
          </p>
        </div>
      </div>
      <Card className="panel holdings-panel">
        <CardHeader className="holdings-header">
          <div>
            <h2>Positions</h2>
            <p>Positions for the connected wallet</p>
          </div>
          <form
            className="lookup-form"
            onSubmit={(e) => {
              e.preventDefault();
              onLookup(marketId);
            }}
          >
            <Input
              placeholder="Market ID (0x…)"
              aria-label="Market ID"
              value={marketId}
              onChange={(e) => setMarketId(e.target.value)}
            />
            <Button
              variant="outline"
              type="submit"
              disabled={!marketId || !!busy}
            >
              Look up
            </Button>
            <button
              type="button"
              className="icon-button"
              aria-label="Refresh positions"
              onClick={onRefresh}
              disabled={!connected || loading || !!busy}
            >
              <RefreshCw size={16} />
            </button>
          </form>
        </CardHeader>
        {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
        {loading ? (
          <p className="levels-empty" role="status">
            Finding positions on Midnight…
          </p>
        ) : null}
        {positions.length ? (
          <div className="holdings-list">
            {positions.map((position) => (
              <PositionRow
                key={position.id}
                {...{ deployment, position, busy, onAction }}
              />
            ))}
          </div>
        ) : (
          <div className="book-empty holdings-empty">
            {connected ? <Landmark size={27} /> : <Wallet size={27} />}
            <strong>
              {connected ? "No positions loaded" : "Connect a wallet"}
            </strong>
            <p>
              {connected
                ? "Enter a market ID or fill a quote to view a position."
                : "Connect your wallet to read positions on Midnight."}
            </p>
            {!connected && (
              <Button variant="outline" onClick={onConnect}>
                Connect wallet
              </Button>
            )}
          </div>
        )}
      </Card>
    </>
  );
}

export function ActivityView({ entries }: { entries: Activity[] }) {
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Activity</h1>
          <p>Quote, fill, and position actions from this session.</p>
        </div>
      </div>
      <Card className="panel holdings-panel">
        <CardHeader className="holdings-header">
          <div>
            <h2>Recent activity</h2>
          </div>
        </CardHeader>
        {!entries.length ? (
          <div className="book-empty holdings-empty">
            <List size={27} />
            <strong>No activity yet</strong>
            <p>Published quotes and position updates will appear here.</p>
          </div>
        ) : (
          <div className="holdings-list">
            {entries.map((entry) => (
              <article className="activity-row" key={entry.id}>
                <span className="activity-icon">
                  <Check size={17} />
                </span>
                <div>
                  <h3>{entry.title}</h3>
                  <p>{entry.detail}</p>
                </div>
                <span className="activity-date">
                  <Clock3 size={14} /> {maturityDate(entry.time)}
                </span>
                {entry.hash ? (
                  <span title={entry.hash} className="maker-id">
                    {short(entry.hash)}
                  </span>
                ) : (
                  <CircleHelp size={15} aria-label="Signed quote" />
                )}
              </article>
            ))}
          </div>
        )}
      </Card>
    </>
  );
}
