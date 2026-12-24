import { useEffect, useState } from "react";
import { skipToken, useQuery } from "@tanstack/react-query";
import { formatUnits } from "viem";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { Token } from "./token";
import { RangeSlider } from "@/components/motion/range-slider";
import { MotionButton as Button } from "@/components/ui/motion-button";
import { OrderTicket, TicketAmount } from "./order-ticket";
import { MaturityDetails } from "./maturity-details";
import { TenorControl } from "./tenor-control";
import { MIN_BORROW_HEALTH_FACTOR, maxBorrowBps } from "./borrow-health";
import { amount, display, rollingMaturity, DAY, type Side } from "./market";
import type { BlueMarket, MidnightTerm } from "./market-catalog";
import { marketBorrowEstimate, quoteEstimate } from "./quote-estimate";
import { rateLabel } from "./book-depth";
import { fixedApr, rollingUnits, previewPrice } from "./midnight-order";

export type Draft = { side: Side; value: string; type: "market" | "limit" };
export function MidnightTicket({
  pair,
  pending,
  loadingBook,
  market,
  tenor,
  onTerm,
  draft,
  change,
  top,
  bookStatus,
  seconds,
}: {
  pair?: BlueMarket;
  pending: boolean;
  loadingBook: boolean;
  market?: MidnightTerm;
  tenor: number;
  onTerm: (tenor: number) => void;
  draft: Draft;
  change: (d: Draft) => void;
  top?: string;
  bookStatus: string;
  seconds: number;
}) {
  const { side, type, value } = draft;
  const borrowing = side === "borrow";
  const limit = type === "limit";
  const loan = pair?.loan;
  const collateral = pair?.collateral;
  const chainId = pair?.chainId;
  const decimals = loan?.decimals ?? 0;
  const collateralDecimals = collateral?.decimals ?? 0;
  const [posted, setPosted] = useState("");
  const [rate, setRate] = useState("");
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<{
    estimate: NonNullable<ReturnType<typeof quoteEstimate>>;
    apr: string;
    collateralAmount: string | null;
  }>();
  const closeReview = () => setOpen(false);
  const principal = amount(value, decimals);
  const [target, setTarget] = useState(0n);
  useEffect(() => {
    const timeout = setTimeout(() => setTarget(principal), 300);
    return () => clearTimeout(timeout);
  }, [principal]);
  const quote = useQuery({
    queryKey: ["midnight-preview", market?.market_id, side, target.toString()],
    queryFn:
      !limit &&
      tenor > 0 &&
      market &&
      seconds > 0 &&
      target > 0n &&
      target === principal &&
      top
        ? ({ signal }) => previewPrice(market.market_id, side, target, signal)
        : skipToken,
    retry: false,
    staleTime: 5000,
    refetchInterval: 15000,
  });
  const price =
    !top || (quote.isError && principal > 0n)
      ? undefined
      : principal > 0n
        ? target === principal
          ? quote.data
          : undefined
        : top
          ? BigInt(top)
          : undefined;
  const estimate = !tenor
    ? null
    : limit
      ? quoteEstimate(value, rate, tenor, decimals)
      : price
        ? marketBorrowEstimate(
            principal,
            rollingUnits(principal, price, seconds, tenor, side),
          )
        : null;
  const blueLltv = BigInt(pair?.lltvWad ?? 0);
  const referenceLltv = BigInt(market?.lltv ?? blueLltv);
  const maxBps = maxBorrowBps(
    blueLltv < referenceLltv ? blueLltv : referenceLltv,
  );
  const ratio =
    borrowing && loan?.price?.usd && collateral?.price?.usd
      ? collateral.price.usd / loan.price.usd
      : 0;
  const collateralValue =
    Number(
      formatUnits(amount(posted, collateralDecimals), collateralDecimals),
    ) * ratio;
  const debt = estimate ? Number(formatUnits(estimate.total, decimals)) : 0;
  const ltv = collateralValue > 0 ? (debt / collateralValue) * 100 : 0;
  const limitUnit = quoteEstimate("1", rate, tenor, 18);
  const referenceApr = top ? fixedApr(BigInt(top), seconds) : null;
  const factor =
    referenceApr === null
      ? 0
      : 1 / (1 + ((referenceApr / 100) * tenor) / (365 * DAY));
  const requiredCollateral =
    ratio && maxBps && debt
      ? Math.ceil(
          ((debt * 10000) / maxBps / ratio) * 10 ** collateralDecimals,
        ) /
        10 ** collateralDecimals
      : null;
  const warning = !tenor
    ? "Enter a valid tenor."
    : !limit && (!market || seconds <= 0)
      ? "No active Midnight maturity."
      : !limit && !top
        ? bookStatus || "No liquidity on this side. Try a limit order."
        : !limit && principal > 0n && target === principal && quote.isError
          ? "Quote unavailable for this amount."
          : borrowing && limit && estimate && !requiredCollateral
            ? "Collateral estimate unavailable."
            : borrowing && !limit && estimate && !collateralValue
              ? "Enter collateral with an available USD price."
              : borrowing && !limit && ltv > maxBps / 100
                ? `Reduce the amount to keep estimated health factor at least ${MIN_BORROW_HEALTH_FACTOR}.`
                : null;
  const note =
    pending || review || (loadingBook && !limit)
      ? null
      : (warning ?? (!limit && quote.isFetching ? "Updating quote…" : null));
  const apr = limit
    ? rateLabel(rate && limitUnit ? Number(rate) : null)
    : rateLabel(price ? fixedApr(price, seconds) : null);
  const reviewLabel = limit ? "Review limit order" : "Review fill";
  const summary = (
    <dl className="ticket-summary">
      <div>
        <dt>Fixed APR</dt>
        <dd>
          {loadingBook && !limit ? (
            <span className="market-placeholder" />
          ) : (
            apr
          )}
        </dd>
      </div>
      {borrowing && limit ? (
        <div>
          <dt title="Estimated from token USD prices and the lower of the Blue and Midnight LLTVs">
            Est. collateral · HF {MIN_BORROW_HEALTH_FACTOR}
          </dt>
          <dd>
            {requiredCollateral
              ? `${requiredCollateral} ${collateral?.symbol ?? ""}`
              : "0.00"}
          </dd>
        </div>
      ) : null}
      <MaturityDetails
        side={side}
        deployment={{ loanDecimals: decimals, loanSymbol: loan?.symbol ?? "" }}
        estimate={estimate}
      />
    </dl>
  );
  return (
    <>
      {" "}
      <OrderTicket
        busy={pending ? "Loading" : undefined}
        side={side}
        setSide={(next) => change({ ...draft, side: next, value: "" })}
        orderType={type}
        setOrderType={(next) => change({ ...draft, type: next })}
      >
        <div className="panel ticket borrow-ticket">
          <div className="ticket-fields">
            {borrowing && !limit ? (
              <TicketAmount
                disabled={pending}
                id="midnight-collateral"
                label="Collateral"
                symbol={collateral?.symbol ?? ""}
                chainId={chainId}
                address={collateral?.address}
                value={posted}
                onChange={setPosted}
              />
            ) : null}
            <TicketAmount
              disabled={pending}
              id="midnight-principal"
              label={borrowing ? "Borrow amount" : "Lend amount"}
              symbol={loan?.symbol ?? ""}
              chainId={chainId}
              address={loan?.address}
              value={value}
              onChange={(value) => change({ ...draft, value })}
            />
            {limit ? (
              <label className="ticket-ltv">
                Limit APR (%)
                <input
                  className="midnight-input"
                  inputMode="decimal"
                  value={rate}
                  placeholder="0.00"
                  onChange={(event) => {
                    const value = event.target.value;
                    if (/^\d*(\.\d{0,2})?$/.test(value)) setRate(value);
                  }}
                  onBlur={() => {
                    if (/\d/.test(rate)) setRate(Number(rate).toFixed(2));
                  }}
                />
              </label>
            ) : null}
          </div>
          {borrowing && !limit ? (
            <div className="ticket-ltv">
              <div className="ticket-ltv-heading">
                <span
                  title={`Estimated from token USD prices at maturity debt, minimum HF ${MIN_BORROW_HEALTH_FACTOR}`}
                >
                  Est. LTV
                </span>
                <output>
                  {pending ? (
                    <span className="market-placeholder" />
                  ) : (
                    <>
                      {ltv.toFixed(2)}% / Max {maxBps / 100}%
                    </>
                  )}
                </output>
              </div>
              <RangeSlider
                id="midnight-ltv"
                aria-label="Estimated LTV"
                className="h-7"
                max={maxBps || 10000}
                disabled={!collateralValue || !factor || !maxBps}
                value={Math.min(Math.round(ltv * 100), maxBps)}
                tickStep={500}
                formatValueText={(v) => `${v / 100}%`}
                onValueChange={(v) => {
                  const assets = ((collateralValue * v) / 10000) * factor;
                  change({
                    ...draft,
                    value:
                      assets >= 0 && assets < 1e21
                        ? assets
                            .toFixed(Math.min(decimals, 12))
                            .replace(/(\.\d*?)0+$/, "$1")
                            .replace(/\.$/, "")
                        : "",
                  });
                }}
              />
            </div>
          ) : null}
          <TenorControl disabled={pending} tenor={tenor} onChange={onTerm} />
          {summary}
          {note ? (
            <p className="midnight-note" role="status">
              {note}
            </p>
          ) : null}
          <Button
            type="button"
            className="ticket-cta"
            disabled={
              !estimate || !!warning || pending || (!limit && loadingBook)
            }
            onClick={() => {
              if (!estimate || warning) return;
              setReview({
                estimate,
                apr,
                collateralAmount: borrowing
                  ? limit
                    ? String(requiredCollateral)
                    : posted
                  : null,
              });
              setOpen(true);
            }}
          >
            {reviewLabel}
          </Button>
        </div>
      </OrderTicket>
      <ConfirmationDialog
        open={open}
        title={reviewLabel}
        description="Review the estimated order terms."
        busy={false}
        done={false}
        actionDisabled
        onConfirm={closeReview}
        onClose={closeReview}
        onCloseComplete={() => setReview(undefined)}
        secondaryAction={{ label: "Back to order", onClick: closeReview }}
      >
        {review && loan && collateral ? (
          <>
            <div className="review-hero">
              <span>
                {borrowing ? "Borrow" : "Lend"} · {limit ? "Limit" : "Market"}
              </span>
              <div className="review-amount">
                <Token
                  size="lg"
                  symbol={loan.symbol}
                  address={loan.address}
                  chainId={chainId}
                />
                <strong>
                  {display(review.estimate.principal, decimals, true)}{" "}
                  {loan.symbol}
                </strong>
              </div>
            </div>
            <div className="review-summary">
              <dl className="ticket-summary">
                <div>
                  <dt>Market</dt>
                  <dd>
                    {loan.symbol} / {collateral.symbol}
                  </dd>
                </div>
                <div>
                  <dt>Maturity</dt>
                  <dd>{rollingMaturity(tenor)}</dd>
                </div>
                {review.collateralAmount && (
                  <div>
                    <dt>{limit ? "Est. collateral" : "Collateral"}</dt>
                    <dd>
                      {review.collateralAmount} {collateral.symbol}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Fixed APR</dt>
                  <dd>{review.apr}</dd>
                </div>
                <MaturityDetails
                  side={side}
                  deployment={{
                    loanDecimals: decimals,
                    loanSymbol: loan.symbol,
                  }}
                  estimate={review.estimate}
                />
              </dl>
            </div>
          </>
        ) : null}
      </ConfirmationDialog>
    </>
  );
}
