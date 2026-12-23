import { LendRateRow } from "./lend-rate-comparison";
import { marketLendEstimate } from "./market-lend";
import { useQuery } from "@tanstack/react-query";
import { readWalletQuotes } from "./wallet-quotes";
import { QuotesTable } from "./account-tables";
import { portfolioQuotes } from "./portfolio";
import { PortfolioTableSkeleton } from "./portfolio-loading";
import { TenorControl } from "./tenor-control";
import {
  MIN_BORROW_HEALTH_FACTOR,
  borrowLltv,
  collateralForDebt,
  maxBorrowBps,
} from "./borrow-health";
import { TicketAmount, OrderTicket } from "./order-ticket";
import { RefreshCw, ShieldCheck, Wallet, Zap } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { formatUnits, zeroAddress, type Address, type Hex } from "viem";
import { BookAmount } from "./book-amount";
import { MaturityDetails } from "./maturity-details";
import { marketBorrowEstimate } from "./quote-estimate";
import { LendSourcePicker, useLendSource } from "./lend-source";
import type { LendSource } from "./blue-funding";
import { LimitTicket } from "./limit-ticket";
import { ORACLE_PRICE_SCALE } from "../../../packages/sdk/src/chain.ts";
import { ceilDiv, prices, settle } from "../../../packages/sdk/src/math.ts";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import { InlineNotice } from "@/components/inline-notice";
import { RangeSlider } from "@/components/motion/range-slider";
import { Badge } from "@/components/ui/badge";
import { MotionButton as Button } from "@/components/ui/motion-button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/motion/tabs";
import {
  type Book,
  type Deployment,
  type Funding,
  type QuoteRow,
  type QuoteDraft,
  type Side,
  amount,
  apr,
  aprLabel,
  capacity,
  compact,
  display,
  fillable,
  rollingMaturity,
  networkName,
  short,
} from "./market";
import { TradingMarket } from "./trading-market";
import type { BlueMarket } from "./market-catalog";
import { MarketLineChart } from "./market-line-chart";
import { bookLevels } from "./order-book";

const fundingInfo = {
  blue: { title: "Morpho Blue", icon: Zap },
  wallet: { title: "Wallet", icon: Wallet },
  collateral: { title: "Wallet", icon: Wallet },
  escrow: { title: "Escrow", icon: ShieldCheck },
};

export function FundingBadge({ source }: { source: Funding }) {
  const { title, icon: Icon } = fundingInfo[source];
  return (
    <Badge variant="secondary" className={`funding-badge funding-${source}`}>
      <Icon size={13} /> {title}
    </Badge>
  );
}

type WalletFunds = { loan: bigint; collateral: bigint };

export type FillInput = {
  row: QuoteRow;
  units: bigint;
  assets: bigint;
  collateral: bigint;
  source?: LendSource;
};

const LTV_BPS = 10_000n;

function QuoteTicket({
  side,
  row,
  deployment,
  book,
  busy,
  account,
  funds,
  tenorControl,
  blueMarket,
  tenor,
  onFill,
}: {
  side: Side;
  row?: QuoteRow;
  deployment: Deployment;
  book: Book | null;
  busy: string;
  account: Address | null;
  funds?: WalletFunds;
  tenorControl?: ReactNode;
  blueMarket: string;
  tenor: number;
  onFill: (input: FillInput) => void;
}) {
  const borrowing = side === "borrow";
  const funding = useLendSource({
    deployment,
    account,
    blueMarket,
    tenor,
    balance: funds?.loan,
    enabled: !borrowing,
    refreshKey: book?.snapshot.blockNumber,
  });
  const [borrowValue, setBorrowValue] = useState("");
  const [lendEdit, setLendEdit] = useState({ scope: "", value: "" });
  const [manualCollateral, setCollateral] = useState<string>();
  const fee = BigInt(row?.settlementFee ?? "0");
  const max = BigInt(row?.estimatedUnits ?? "0");
  const lendCapacity =
    row && !borrowing
      ? marketLendEstimate(0n, max, row.tick, fee, funding.available ?? 0n)
          .capacity
      : 0n;
  const lendScope = `${deployment.id}/${account}/${tenor}/${row?.id}/${funding.source}/${funding.salt ?? ""}`;
  const value = borrowing
    ? borrowValue
    : lendEdit.scope === lendScope
      ? lendEdit.value
      : lendCapacity > 0n
        ? formatUnits(lendCapacity, deployment.loanDecimals)
        : "";
  const setValue = (next: string) =>
    borrowing
      ? setBorrowValue(next)
      : setLendEdit({ scope: lendScope, value: next });
  const entered = amount(value, deployment.loanDecimals);
  const lendEstimate =
    row && !borrowing
      ? marketLendEstimate(entered, max, row.tick, fee, funding.available ?? 0n)
      : null;
  const proceedsPerUnit =
    borrowing && row ? prices(true, row.tick, fee).seller : 0n;
  const units = borrowing
    ? proceedsPerUnit > 0n
      ? ceilDiv(entered * WAD, proceedsPerUnit)
      : 0n
    : (lendEstimate?.units ?? 0n);
  const share =
    !borrowing && lendCapacity > 0n
      ? Math.min(
          100,
          Number((entered * 100n + lendCapacity / 2n) / lendCapacity),
        )
      : 0;
  const settles = row
    ? settle(row.buy, row.tick, fee, units)
    : { buyerAssets: 0n, sellerAssets: 0n };
  const assets = borrowing ? settles.sellerAssets : settles.buyerAssets;
  const pricing =
    borrowing && !book?.snapshot.stale ? book?.collateralPricing : null;
  const price = BigInt(pricing?.price ?? "0");
  const maxLtvBps = maxBorrowBps(borrowLltv(pricing));
  const suggested = collateralForDebt(units, price, maxLtvBps);
  const collateral =
    manualCollateral ??
    (suggested ? formatUnits(suggested, deployment.collateralDecimals) : "");
  const posted = amount(collateral, deployment.collateralDecimals);
  const collateralValue = (posted * price) / ORACLE_PRICE_SCALE;
  const maxDebt = (collateralValue * BigInt(maxLtvBps)) / LTV_BPS;
  const ltvBps =
    collateralValue > 0n && row
      ? (units * LTV_BPS + collateralValue / 2n) / collateralValue
      : null;
  const sliderValue = Math.min(maxLtvBps, Number(ltvBps ?? 0n));
  const ltvLabel = ltvBps === null ? "0" : `${formatUnits(ltvBps, 2)}%`;
  const ltvReadout =
    price > 0n
      ? `${ltvLabel}/Max ${maxLtvBps / 100}%`
      : book && !busy && !book.snapshot.stale
        ? "Price unavailable"
        : ltvLabel;

  function setBorrowLtv(bps: number) {
    if (!row) return;
    // Midnight measures the LTV against the debt due at maturity.
    setCollateral(collateral);
    const targetDebt = (collateralValue * BigInt(bps)) / LTV_BPS;
    const { sellerAssets } = settle(true, row.tick, fee, targetDebt);
    setValue(formatUnits(sellerAssets, deployment.loanDecimals));
  }

  const selfFill =
    !!row && !!account && row.maker.toLowerCase() === account.toLowerCase();
  const restricted =
    !!row &&
    !!account &&
    row.allowedTaker !== zeroAddress &&
    row.allowedTaker.toLowerCase() !== account.toLowerCase();
  const insufficient = borrowing
    ? funds && posted > funds.collateral
    : funding.available !== undefined && entered > funding.available;
  const liveWrite =
    deployment.chainId === 31337 || deployment.chainId === 31338;
  const warning = selfFill
    ? "This quote belongs to your wallet."
    : restricted
      ? "This quote is restricted to another taker."
      : book?.snapshot.stale
        ? "Refresh the book before filling this quote."
        : row &&
            (borrowing
              ? units > max
              : entered > (lendEstimate?.fullPayment ?? 0n))
          ? "The amount exceeds this quote’s available capacity."
          : !borrowing && account && (!funding.ready || !funding.selection)
            ? "Selected lending source unavailable. Choose another source or refresh."
            : insufficient
              ? `Insufficient available ${borrowing ? deployment.collateralSymbol : deployment.loanSymbol} in the selected source.`
              : borrowing && entered > 0n && posted === 0n
                ? "Enter a positive collateral amount."
                : borrowing && !price
                  ? "Collateral price unavailable."
                  : borrowing && units > maxDebt
                    ? `Reduce the amount to keep health factor at least ${MIN_BORROW_HEALTH_FACTOR}.`
                    : !liveWrite
                      ? "Use a local Anvil deployment to submit fills."
                      : null;
  const actionable =
    !!row &&
    !!book &&
    !warning &&
    !busy &&
    fillable(row) &&
    units > 0n &&
    assets > 0n;

  const fixedApr = row ? apr(row) : null;
  return (
    <div className={`panel ticket${borrowing ? " borrow-ticket" : ""}`}>
      {borrowing ? (
        <>
          <div className="ticket-fields">
            <TicketAmount
              id="fill-collateral"
              label="Collateral"
              symbol={deployment.collateralSymbol}
              chainId={deployment.canonicalChainId}
              address={deployment.wrappedCollateral}
              value={collateral}
              onChange={setCollateral}
            />
            <TicketAmount
              id="fill-borrow"
              label="Borrow amount"
              symbol={deployment.loanSymbol}
              chainId={deployment.canonicalChainId}
              address={deployment.loanToken}
              value={value}
              onChange={setValue}
            />
          </div>
          <div className="ticket-ltv">
            <div className="ticket-ltv-heading">
              <span>LTV</span>
              <output htmlFor="fill-ltv">{ltvReadout}</output>
            </div>
            <RangeSlider
              id="fill-ltv"
              className="h-7"
              aria-label="Loan-to-value (LTV)"
              formatValueText={(bps) => `${bps / 100}%`}
              max={maxLtvBps}
              tickStep={500}
              value={sliderValue}
              disabled={
                !maxLtvBps || !collateralValue || !proceedsPerUnit || !!busy
              }
              onValueChange={setBorrowLtv}
            />
          </div>
          {tenorControl}
          <dl className="ticket-summary">
            <div>
              <dt>Fixed APR</dt>
              <dd>{fixedApr === null ? "0.00%" : `${fixedApr.toFixed(2)}%`}</dd>
            </div>
            <MaturityDetails
              side={side}
              deployment={deployment}
              estimate={marketBorrowEstimate(assets, units)}
            />
          </dl>
        </>
      ) : (
        <>
          <LendSourcePicker
            funding={funding}
            deployment={deployment}
            busy={!!busy}
          />
          <div className="ticket-fields">
            <TicketAmount
              id="fill-lend"
              label="Lend amount"
              symbol={deployment.loanSymbol}
              chainId={deployment.canonicalChainId}
              address={deployment.loanToken}
              value={value}
              onChange={setValue}
              disabled={!row}
              describedBy="fill-lend-description"
            />
            <p id="fill-lend-description" className="sr-only">
              Maximum total payment today, including execution fees.
            </p>
            <div className="amount-scale">
              <RangeSlider
                id="fill-capacity"
                tone="subtle"
                className="h-7"
                aria-label="Share of available lending payment capacity"
                formatValueText={(percent) => `${percent}%`}
                value={share}
                tickStep={5}
                disabled={!lendCapacity || !!busy}
                onValueChange={(percent) =>
                  setValue(
                    formatUnits(
                      (lendCapacity * BigInt(percent)) / 100n,
                      deployment.loanDecimals,
                    ),
                  )
                }
              />
              <output htmlFor="fill-capacity">{share}%</output>
            </div>
          </div>
          {tenorControl}
          <dl className="ticket-summary">
            <div>
              <dt>Principal amount</dt>
              <dd>
                {row
                  ? `${display(assets, deployment.loanDecimals, true)} ${deployment.loanSymbol}`
                  : `0.00 ${deployment.loanSymbol}`}
              </dd>
            </div>
            {!!lendEstimate?.executionFee && (
              <div>
                <dt>Execution fee · included</dt>
                <dd>
                  {formatUnits(
                    lendEstimate.executionFee,
                    deployment.loanDecimals,
                  )}{" "}
                  {deployment.loanSymbol}
                </dd>
              </div>
            )}
            <div>
              <dt>Maturity</dt>
              <dd>{row ? rollingMaturity(row.tenor) : "Select a term"}</dd>
            </div>
            <LendRateRow
              deployment={deployment}
              marketId={blueMarket}
              payment={assets}
              total={units}
              tenor={row?.tenor ?? tenor}
            />
          </dl>
        </>
      )}
      {warning && row ? <InlineNotice>{warning}</InlineNotice> : null}
      <Button
        className="ticket-cta"
        disabled={!actionable}
        onClick={() =>
          row &&
          onFill({
            row,
            units,
            assets,
            collateral: posted,
            ...(!borrowing && funding.selection
              ? { source: funding.selection }
              : {}),
          })
        }
      >
        {busy ||
          (!row
            ? "No quotes for this tenor"
            : account
              ? "Review fill"
              : "Connect wallet to fill")}
      </Button>
    </div>
  );
}

function BookLevels({
  title,
  side,
  rows,
  depth,
  selected,
  deployment,
  onSelect,
  showEmpty,
}: {
  title: string;
  side: "bid" | "ask";
  rows: QuoteRow[];
  depth: number;
  selected?: Hex;
  deployment: Deployment;
  onSelect: (row: QuoteRow) => void;
  showEmpty: boolean;
}) {
  const levelsRef = useRef<HTMLFieldSetElement>(null);
  const levels = bookLevels(rows, depth);
  const levelCount = levels.length;
  useLayoutEffect(() => {
    const panel = levelsRef.current;
    if (side === "ask" && panel && levelCount > 0)
      panel.scrollTop = panel.scrollHeight;
  }, [side, levelCount]);
  const largest = levels.at(-1)?.total ?? 0n;
  return (
    <fieldset
      ref={levelsRef}
      className={`book-levels level-${side}`}
      aria-label={title}
    >
      {rows.length ? (
        levels.map(({ row, size, total, apr }) => (
          <button
            type="button"
            className="book-level"
            key={row.id}
            aria-label={`Select ${side === "ask" ? "lend" : "borrow"} at ${apr === null ? "unavailable APR" : `${apr.toFixed(2)}% APR`}, ${display(size, deployment.loanDecimals, true)} ${deployment.loanSymbol} from ${short(row.maker)}`}
            aria-pressed={selected === row.id}
            onClick={() => onSelect(row)}
            style={
              {
                "--depth": largest
                  ? `${Number((total * 100n) / largest)}%`
                  : "0%",
              } as CSSProperties
            }
            title={`Simple annualized return over the quote tenor, before fees · ${aprLabel(row)}% simple APR · ${fundingInfo[row.fundingSource].title} · ${short(row.maker)}`}
          >
            <strong>{apr === null ? "0.00%" : `${apr.toFixed(2)}%`}</strong>
            <BookAmount
              value={size}
              decimals={deployment.loanDecimals}
              description="Available principal at this quote"
              fixed
            />
            <BookAmount
              value={total}
              decimals={deployment.loanDecimals}
              description="Cumulative size from the highest APR on this side"
              fixed
            />
          </button>
        ))
      ) : showEmpty ? (
        <p className="levels-empty">No active {title.toLowerCase()}</p>
      ) : null}
    </fieldset>
  );
}

export function ManagedQuotes({
  rows,
  deployment,
  connected,
  busy,
  loading,
  error,
  onConnect,
  onAction,
}: {
  rows: QuoteRow[];
  deployment: Deployment;
  connected: boolean;
  busy: string;
  loading: boolean;
  error: string;
  onConnect: () => void;
  onAction: (row: QuoteRow, operation: "cancel" | "withdraw-blue") => void;
}) {
  if (!connected)
    return (
      <div className="account-quotes-empty">
        <Button variant="outline" onClick={onConnect}>
          Connect wallet
        </Button>
      </div>
    );
  if (loading && !rows.length)
    return <PortfolioTableSkeleton view="quotes" framed={false} />;
  if (error && !rows.length)
    return <InlineNotice tone="error">{error}</InlineNotice>;
  return (
    <>
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
      <QuotesTable
        rows={portfolioQuotes([{ profile: deployment, quotes: rows }], {
          loan: [],
          collateral: [],
        })}
        busy={busy}
        onAction={(_, row, action) => onAction(row, action)}
        label="Your quotes in this market across all tenors"
        emptyMessage="No quotes for this wallet in the selected market."
      />
    </>
  );
}

export function MarketView({
  deployment,
  selectedMarket,
  refreshKey,
  tenor,
  setTenor,
  book,
  loading,
  error,
  account,
  busy,
  onRefresh,
  onCreate,
  onFill,
  positionsPanel,
  funds,
  onConnect,
  onQuoteAction,
}: {
  deployment: Deployment;
  selectedMarket: BlueMarket;
  refreshKey: number;
  tenor: number;
  setTenor: (tenor: number) => void;
  book: Book | null;
  loading: boolean;
  error: string;
  account: Address | null;
  busy: string;
  onRefresh: () => void;
  onCreate: (draft?: QuoteDraft) => void;
  onFill: (input: FillInput) => void;
  positionsPanel: ReactNode;
  funds?: WalletFunds;
  onConnect: () => void;
  onQuoteAction: (row: QuoteRow, operation: "cancel" | "withdraw-blue") => void;
}) {
  const [side, setSide] = useState<Side>("borrow");
  const [orderType, setOrderType] = useState<"limit" | "market">("market");

  const [chosen, setChosen] = useState<Hex>();
  const bids = (book?.bids ?? []).filter(fillable);
  const asks = (book?.asks ?? []).filter(fillable);
  const byPrice = (a: QuoteRow, b: QuoteRow) =>
    BigInt(a.unitPrice) < BigInt(b.unitPrice)
      ? -1
      : BigInt(a.unitPrice) > BigInt(b.unitPrice)
        ? 1
        : 0;
  bids.sort((a, b) => byPrice(b, a));
  asks.sort(byPrice);
  const active = [...bids, ...asks];
  const ownQuotes = useQuery({
    queryKey: [
      "market-wallet-quotes",
      deployment.chainId,
      deployment.id,
      account,
      refreshKey,
    ],
    enabled: !!account,
    queryFn: ({ signal }) => {
      if (!account) throw new Error("Connect wallet to load quotes.");
      return readWalletQuotes(deployment, account, signal);
    },
    placeholderData: (previous, query) =>
      query?.queryKey[1] === deployment.chainId &&
      query.queryKey[2] === deployment.id &&
      query.queryKey[3] === account
        ? previous
        : undefined,
    refetchInterval: 15_000,
    retry: false,
  });
  const mine = ownQuotes.data ?? [];
  const choices = side === "borrow" ? bids : asks;
  const selected = choices.find((quote) => quote.id === chosen) ?? choices[0];
  const bestBid = bids.find((quote) => quote.indicatedAprWad !== null);
  const bestAsk = asks.find((quote) => quote.indicatedAprWad !== null);
  const bestBorrowApr = bestBid ? apr(bestBid) : null;
  const bestLendApr = bestAsk ? apr(bestAsk) : null;
  const aprSpread =
    bestBorrowApr === null || bestLendApr === null
      ? null
      : bestLendApr - bestBorrowApr;
  const total = active.reduce((sum, row) => sum + capacity(row), 0n);
  const bookStatus =
    error ||
    (!loading && book?.snapshot.stale
      ? "Stale snapshot. Refresh the Loan Book."
      : "");
  const selectTenor = (next: number) => {
    if (next === tenor) return;
    setTenor(next);
    setChosen(undefined);
  };
  const selectQuote = (quote: QuoteRow) => {
    setOrderType("market");
    setSide(quote.buy ? "borrow" : "lend");
    setChosen(quote.id);
  };

  const supported = deployment.tenors.includes(tenor);
  const tenorControl = (
    <TenorControl tenor={tenor} onChange={selectTenor} disabled={!!busy} />
  );

  const accountPanel = (
    <Tabs
      variant="underline"
      key="account-views-my-quotes"
      defaultValue="my-quotes"
      className="terminal-account"
    >
      <TabsList
        aria-label="Market account views"
        className="terminal-account-tabs"
      >
        <TabsTrigger
          value="my-quotes"
          indicatorClassName="account-tab-indicator"
        >
          My quotes
        </TabsTrigger>
        <TabsTrigger
          value="positions"
          indicatorClassName="account-tab-indicator"
        >
          My positions
        </TabsTrigger>
      </TabsList>
      <TabsContent value="my-quotes">
        <ManagedQuotes
          rows={mine}
          deployment={deployment}
          connected={!!account}
          busy={busy}
          loading={!!account && ownQuotes.isPending}
          error={
            ownQuotes.isError
              ? "Could not refresh quotes for all tenors. Refresh to try again."
              : ""
          }
          onConnect={onConnect}
          onAction={onQuoteAction}
        />
      </TabsContent>
      <TabsContent value="positions">{positionsPanel}</TabsContent>
    </Tabs>
  );

  return (
    <TradingMarket
      chainId={deployment.canonicalChainId}
      network={networkName(deployment.network)}
      deployment={deployment}
      selected={selectedMarket}
      disabled={!!busy}
      forkChart={
        supported ? (
          <MarketLineChart deployment={deployment} tenor={tenor} />
        ) : (
          <div className="book-empty holdings-empty" role="status">
            This tenor is unavailable on the fork. Use Limit to preview an
            order.
          </div>
        )
      }
      forkBook={
        <section className="terminal-book" aria-labelledby="order-book-title">
          <header className="terminal-section-heading book-heading">
            <div className="book-heading-summary">
              <h2 id="order-book-title">Loan Book</h2>
              <div className="book-liquidity-legend">
                <span className="book-side-label book-lend">
                  Lend liquidity
                </span>
                <span className="book-side-label book-borrow">
                  Borrow liquidity
                </span>
              </div>
            </div>
            <span
              className="book-heading-status"
              role="status"
              title={bookStatus}
            >
              {bookStatus}
            </span>
            <button
              type="button"
              className="icon-button"
              aria-label="Refresh Loan Book"
              aria-busy={loading}
              title="Refresh Loan Book"
              onClick={onRefresh}
              disabled={loading}
            >
              <RefreshCw size={16} className={loading ? "spin" : undefined} />
            </button>
          </header>
          <div className="book-content">
            <div className="book-columns" aria-hidden="true">
              <span title="Simple annualized return over the quote tenor, before fees">
                APR
              </span>
              <span>Size ({deployment.loanSymbol})</span>
              <span>Total ({deployment.loanSymbol})</span>
            </div>
            <BookLevels
              side="ask"
              title="Lend liquidity"
              rows={asks}
              depth={50}
              selected={selected?.id}
              deployment={deployment}
              onSelect={selectQuote}
              showEmpty={!loading && !error}
            />
            <div className="book-divider">
              <strong title="Difference between best lend and borrow APR, in percentage points">
                {aprSpread === null ? "0.00%" : `${aprSpread.toFixed(2)}%`}
              </strong>
              <span>Spread</span>
            </div>
            <BookLevels
              side="bid"
              title="Borrow liquidity"
              rows={bids}
              depth={50}
              selected={selected?.id}
              deployment={deployment}
              onSelect={selectQuote}
              showEmpty={!loading && !error}
            />
          </div>
        </section>
      }
      forkTicket={
        <OrderTicket
          side={side}
          setSide={(next) => {
            setSide(next);
            setChosen(undefined);
          }}
          orderType={orderType}
          setOrderType={setOrderType}
          busy={busy}
        >
          {orderType === "limit" ? (
            <LimitTicket
              book={book}
              collateralBalance={funds?.collateral}
              loanBalance={funds?.loan}
              account={account}
              blueMarket={selectedMarket.id}
              side={side}
              deployment={deployment}
              tenor={tenor}
              tenorControl={tenorControl}
              busy={
                busy ||
                (loading && side === "borrow"
                  ? "Loading collateral price…"
                  : "")
              }
              onCreate={onCreate}
            />
          ) : (
            <QuoteTicket
              key={side}
              blueMarket={selectedMarket.id}
              tenor={tenor}
              side={side}
              row={selected}
              tenorControl={tenorControl}
              deployment={deployment}
              book={book}
              account={account}
              funds={funds}
              busy={busy || (loading ? "Refreshing book…" : "")}
              onFill={onFill}
            />
          )}
        </OrderTicket>
      }
      forkFooter={accountPanel}
      forkLiquidity={
        <div>
          <dt>Quoted liquidity</dt>
          <dd>
            {compact(Number(formatUnits(total, deployment.loanDecimals)))}{" "}
            <span>{deployment.loanSymbol}</span>
          </dd>
        </div>
      }
      forkMetrics={
        <>
          <div>
            <dt>Best borrow APR</dt>
            <dd>
              {bestBorrowApr === null
                ? "0.00%"
                : `${bestBorrowApr.toFixed(2)}%`}
            </dd>
          </div>
          <div>
            <dt>Best lend APR</dt>
            <dd>
              {bestLendApr === null ? "0.00%" : `${bestLendApr.toFixed(2)}%`}
            </dd>
          </div>
        </>
      }
    />
  );
}
