import {
  Check,
  ClipboardCopy,
  Clock3,
  CircleHelp,
  Landmark,
  List,
  RefreshCw,
  Wallet,
} from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { formatUnits, type Hex } from "viem";
import { fixture } from "../../../packages/sdk/src/chain.ts";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { InlineNotice } from "@/components/inline-notice";
import { Card, CardHeader } from "@/components/ui/card";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { MorphingText } from "@/components/morphing-text";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  type Book,
  type Deployment,
  type QuoteInput,
  type QuoteDraft,
  amount,
  rollingMaturity,
  display,
  maturityDate,
  short,
  uid,
  validQuoteExpiry,
} from "./market";
import { borrowHealthFactor, getHealthFactorColor } from "./borrow-health";
import { collateralDraft, quoteEstimate } from "./quote-estimate";
import { MaturityDetails } from "./maturity-details";
import { anvilEnabled } from "./wallet-config";
import { Token } from "./token";

import type { TransactionState } from "./transaction";
import { TransactionStatus } from "./transaction-dialog";

export type Holding = {
  id: Hex;
  side: "borrow" | "lend";
  maturity: number;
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
export type PositionAction = "repay" | "redeem" | "withdraw";

function createQuoteForm(
  initial: QuoteDraft | undefined,
  tenor: number,
): QuoteInput {
  return {
    salt: uid(),
    buy: true,
    cap: "10,000",
    apr: "5.25",
    tenor,
    hours: 24,
    funding: "blue",
    blueMarket: "",
    collateralPerUnitWad: 0n,
    maxWeth: "",
    ...initial,
  };
}

export function QuoteDialog({
  open,
  initial,
  book,
  deployment,
  tenor,
  busy,
  info,
  state,
  onClose,
  onPublish,
  onCopy,
}: {
  open: boolean;
  initial?: QuoteDraft;
  book: Book | null;
  deployment: Deployment;
  tenor: number;
  busy: string;
  info: string;
  state: TransactionState;
  onClose: () => void;
  onPublish: (quote: QuoteInput) => void;
  onCopy: (value: string) => void;
}) {
  const [draft, setDraft] = useState(() => ({
    initial,
    tenor,
    form: createQuoteForm(initial, tenor),
  }));
  // Reset the form for a new ticket without remounting the dialog shell.
  if (draft.initial !== initial || draft.tenor !== tenor) {
    setDraft({
      initial,
      tenor,
      form: createQuoteForm(initial, tenor),
    });
  }
  const form = draft.form.buy
    ? draft.form
    : {
        ...draft.form,
        ...collateralDraft(
          draft.form,
          tenor,
          deployment,
          book,
          draft.form.maxWeth,
        ),
      };
  const estimate = quoteEstimate(
    form.cap,
    form.apr,
    tenor,
    deployment.loanDecimals,
  );
  const health =
    form.buy || !estimate
      ? null
      : borrowHealthFactor(
          estimate.total,
          amount(form.maxWeth, deployment.collateralDecimals),
          book,
        );
  const formRef = useRef<HTMLFormElement>(null);

  const update = <K extends keyof QuoteInput>(key: K, value: QuoteInput[K]) =>
    setDraft((previous) => ({
      ...previous,
      form: { ...previous.form, [key]: value },
    }));
  const term = deployment.tenors.includes(form.tenor) ? form.tenor : tenor;
  const blue = form.buy && form.funding === "blue";
  const minimum =
    form.buy ||
    (health !== null &&
      health >= 1.05 &&
      form.collateralPerUnitWad > 0n &&
      amount(form.maxWeth, deployment.collateralDecimals) > 0n);
  const enabled =
    amount(form.cap, deployment.loanDecimals) > 0n &&
    /^\d+(\.\d{1,8})?$/.test(form.apr) &&
    validQuoteExpiry(form.hours) &&
    minimum &&
    (!blue || /^0x[0-9a-f]{64}$/i.test(form.blueMarket));
  const complete = state.phase === "success" || state.phase === "unknown";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (enabled && !busy && !complete)
      onPublish({
        ...form,
        tenor: term,
        funding: blue ? "blue" : "wallet",
      });
  };
  return (
    <ConfirmationDialog
      open={open}
      title="Review limit order"
      description="Review the quote terms before publishing."
      className="quote-dialog"
      busy={!!busy}
      done={complete}
      actionDisabled={!enabled}
      confirmLabel={busy || "Publish quote"}
      onConfirm={() => formRef.current?.requestSubmit()}
      onClose={onClose}
      status={
        state.phase === "review" ? undefined : (
          <TransactionStatus state={state} />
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
                text={`${form.cap || "0"} ${deployment.loanSymbol}`}
              />
            </strong>
          </div>
        </div>
        <div className="review-summary">
          <dl className="ticket-summary">
            <div>
              <dt>Market</dt>
              <dd>
                {deployment.loanSymbol} / {deployment.collateralSymbol}
              </dd>
            </div>
            <div>
              <dt>Target APR</dt>
              <dd>{form.apr}%</dd>
            </div>
            <div>
              <dt>Maturity</dt>
              <dd>{rollingMaturity(term)}</dd>
            </div>
            <div>
              <dt>Quote Expiry</dt>
              <dd>{form.hours === 168 ? "7 days" : `${form.hours} hours`}</dd>
            </div>
            <MaturityDetails
              totalOnly={!form.buy}
              side={form.buy ? "lend" : "borrow"}
              deployment={deployment}
              estimate={estimate}
            />
            {!form.buy && (
              <div>
                <dt>Est. health factor</dt>
                <dd>
                  <output className={getHealthFactorColor(health)}>
                    {health?.toFixed(2) ?? "—"}
                  </output>
                </dd>
              </div>
            )}
          </dl>
        </div>
        {form.buy ? (
          <fieldset className="dialog-fields" disabled={!!busy || complete}>
            <Label className="field field-wide" htmlFor="quote-funding">
              Funding source
              <select
                id="quote-funding"
                value={form.funding}
                onChange={(e) =>
                  update(
                    "funding",
                    e.target.value === "blue" ? "blue" : "wallet",
                  )
                }
              >
                <option value="wallet">Wallet</option>
                <option value="blue">Morpho variable market</option>
              </select>
            </Label>
            {blue ? (
              <>
                <Label className="field field-wide" htmlFor="blue-market">
                  Morpho Blue market ID
                  <Input
                    id="blue-market"
                    value={form.blueMarket}
                    placeholder="0x…"
                    onChange={(e) => update("blueMarket", e.target.value)}
                    required
                  />
                </Label>
                {deployment.id === "anvil-ethereum" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    onClick={() => update("blueMarket", fixture.demoBlueMarket)}
                  >
                    Use test market
                  </Button>
                ) : null}
                <button
                  type="button"
                  className="copy-salt field-wide"
                  onClick={() => onCopy(form.salt)}
                >
                  <ClipboardCopy size={14} /> Copy funding salt{" "}
                  {short(form.salt)}
                </button>
              </>
            ) : null}
          </fieldset>
        ) : !minimum ? (
          <InlineNotice>
            Return to the order and check collateral. A current price and a
            minimum health factor of 1.05 are required.
          </InlineNotice>
        ) : null}
        {anvilEnabled && state.phase === "review" ? (
          <InlineNotice>
            Compatible orders can fill this quote immediately. Any remaining
            amount stays open until filled, cancelled or expired.
          </InlineNotice>
        ) : null}
        {blue && state.phase === "review" ? (
          <InlineNotice>
            Publishing can supply funds to Morpho Blue before the quote is
            signed.
          </InlineNotice>
        ) : null}
        {info ? (
          <p role="status" className="ticket-warning">
            {info}
          </p>
        ) : null}
      </form>
    </ConfirmationDialog>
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
              <article className="holding" key={position.id}>
                <div className="holding-main">
                  <Token symbol={deployment.loanSymbol} />
                  <div>
                    <h3>
                      {position.side === "borrow" ? "Borrowed" : "Lent"}{" "}
                      {deployment.loanSymbol}
                    </h3>
                    <p>{short(position.id)}</p>
                  </div>
                </div>
                <div className="holding-metric">
                  <span>{position.side === "borrow" ? "Debt" : "Credit"}</span>
                  <strong>
                    {display(
                      position.debt || position.credit,
                      deployment.loanDecimals,
                      true,
                    )}{" "}
                    {deployment.loanSymbol}
                  </strong>
                </div>
                <div className="holding-metric">
                  <span>Maturity</span>
                  <strong>{maturityDate(position.maturity)}</strong>
                </div>
                <div className="holding-metric">
                  <span>
                    {position.side === "borrow"
                      ? `${deployment.collateralSymbol} collateral`
                      : "Redeemable"}
                  </span>
                  <strong>
                    {position.side === "borrow"
                      ? `${formatUnits(position.collateral, deployment.collateralDecimals)} ${deployment.collateralSymbol}`
                      : `${display(position.redeemable, deployment.loanDecimals, true)} ${deployment.loanSymbol}`}
                  </strong>
                </div>
                <div className="holding-actions">
                  {position.side === "borrow" ? (
                    <Button
                      variant="outline"
                      disabled={
                        !!busy || (!position.debt && !position.collateral)
                      }
                      onClick={() =>
                        onAction(
                          position.id,
                          position.debt ? "repay" : "withdraw",
                        )
                      }
                    >
                      {position.debt
                        ? "Repay"
                        : position.collateral
                          ? "Release"
                          : "Closed"}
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
