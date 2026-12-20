import { TenorControl } from "./tenor-control";
import { borrowLltv, collateralForDebt, maxBorrowBps } from "./borrow-health";
import { TicketAmount, OrderTicket } from "./order-ticket";
import {
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  ShieldCheck,
  Wallet,
  Zap,
} from "lucide-react";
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
import { LimitTicket } from "./limit-ticket";
import { ORACLE_PRICE_SCALE } from "../../../packages/sdk/src/chain.ts";
import { ceilDiv, prices, settle } from "../../../packages/sdk/src/math.ts";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import { InlineNotice } from "@/components/inline-notice";
import { RangeSlider } from "@/components/motion/range-slider";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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
  expiresIn,
  fillable,
  rollingMaturity,
  networkName,
  short,
} from "./market";
import { TradingMarket } from "./trading-market";
import { MarketLineChart } from "./market-line-chart";
import { bookLevels, quoteApy } from "./order-book";

const fundingInfo = {
  blue: { title: "Morpho Blue", icon: Zap },
  wallet: { title: "Wallet", icon: Wallet },
  collateral: { title: "Collateral", icon: ShieldCheck },
};

const QUOTES_PER_PAGE = 10;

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
  onFill: (input: FillInput) => void;
}) {
  const borrowing = side === "borrow";
  const [value, setValue] = useState(() =>
    borrowing || !row
      ? ""
      : formatUnits(BigInt(row.estimatedUnits), deployment.loanDecimals),
  );
  const [manualCollateral, setCollateral] = useState<string>();
  const entered = amount(value, deployment.loanDecimals);
  const fee = BigInt(row?.settlementFee ?? "0");
  const proceedsPerUnit =
    borrowing && row ? prices(true, row.tick, fee).seller : 0n;
  const units = borrowing
    ? proceedsPerUnit > 0n
      ? ceilDiv(entered * WAD, proceedsPerUnit)
      : 0n
    : entered;
  const max = BigInt(row?.estimatedUnits ?? "0");
  const share =
    !borrowing && max > 0n
      ? Math.min(100, Number((units * 100n + max / 2n) / max))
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
  const insufficient =
    funds && (borrowing ? posted > funds.collateral : assets > funds.loan);
  const liveWrite =
    deployment.chainId === 31337 || deployment.chainId === 31338;
  const warning = selfFill
    ? "This quote belongs to your wallet."
    : restricted
      ? "This quote is restricted to another taker."
      : book?.snapshot.stale
        ? "Refresh the book before filling this quote."
        : units > max && row
          ? "The amount exceeds this quote’s available capacity."
          : insufficient
            ? `The wallet has insufficient ${borrowing ? deployment.collateralSymbol : deployment.loanSymbol} for this fill.`
            : borrowing && entered > 0n && posted === 0n
              ? "Enter a positive collateral amount."
              : borrowing && !price
                ? "Collateral price unavailable."
                : borrowing && units > maxDebt
                  ? "Reduce the amount to keep health factor at least 1.05."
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
              value={collateral}
              onChange={setCollateral}
            />
            <TicketAmount
              id="fill-borrow"
              label="Borrow amount"
              symbol={deployment.loanSymbol}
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
              <dd>{fixedApr === null ? "—" : `${fixedApr.toFixed(2)}%`}</dd>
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
          {account ? (
            <div className="ticket-funds">
              <span>Available in wallet</span>
              <strong>
                {funds
                  ? `${display(funds.loan, deployment.loanDecimals, true)} ${deployment.loanSymbol}`
                  : "—"}
              </strong>
            </div>
          ) : null}
          <div className="ticket-fields">
            <TicketAmount
              id="fill-face"
              label="Face value"
              symbol={deployment.loanSymbol}
              value={value}
              onChange={setValue}
              disabled={!row}
            />
            <div className="amount-scale">
              <RangeSlider
                id="fill-capacity"
                className="h-7"
                aria-label="Share of quote capacity"
                formatValueText={(percent) => `${percent}%`}
                value={share}
                tickStep={5}
                disabled={!max || !!busy}
                onValueChange={(percent) =>
                  setValue(
                    formatUnits(
                      (max * BigInt(percent)) / 100n,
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
              <dt>Maximum payment</dt>
              <dd>
                {row
                  ? `${display(assets, deployment.loanDecimals, true)} ${deployment.loanSymbol}`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>Face value at maturity</dt>
              <dd>
                {row
                  ? `${display(units, deployment.loanDecimals, true)} ${deployment.loanSymbol}`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>Maturity</dt>
              <dd>{row ? rollingMaturity(row.tenor) : "—"}</dd>
            </div>
          </dl>
        </>
      )}
      {warning && row ? <InlineNotice>{warning}</InlineNotice> : null}
      <Button
        className="ticket-cta"
        disabled={!actionable}
        onClick={() =>
          row && onFill({ row, units, assets, collateral: posted })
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
        levels.map(({ row, size, total, apy }) => (
          <button
            type="button"
            className="book-level"
            key={row.id}
            aria-label={`Select ${side === "ask" ? "lend" : "borrow"} at ${apy === null ? "unavailable APY" : `${apy.toFixed(2)}% APY`}, ${display(size, deployment.loanDecimals, true)} ${deployment.loanSymbol} from ${short(row.maker)}`}
            aria-pressed={selected === row.id}
            onClick={() => onSelect(row)}
            style={
              {
                "--depth": largest
                  ? `${Number((total * 100n) / largest)}%`
                  : "0%",
              } as CSSProperties
            }
            title={`Annualized yield compounded over the quote tenor, before fees · ${aprLabel(row)}% simple APR · ${fundingInfo[row.fundingSource].title} · ${short(row.maker)}`}
          >
            <strong>{apy === null ? "—" : `${apy.toFixed(2)}%`}</strong>
            <BookAmount
              value={size}
              decimals={deployment.loanDecimals}
              description="Available principal at this quote"
              fixed
            />
            <BookAmount
              value={total}
              decimals={deployment.loanDecimals}
              description="Cumulative size from the highest APY on this side"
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

function ManagedQuotes({
  rows,
  deployment,
  connected,
  busy,
  onConnect,
  onAction,
}: {
  rows: QuoteRow[];
  deployment: Deployment;
  connected: boolean;
  busy: string;
  onConnect: () => void;
  onAction: (row: QuoteRow, operation: "cancel" | "withdraw-blue") => void;
}) {
  if (!connected)
    return (
      <div className="account-quotes-empty">
        <p>Connect your wallet to manage its quotes.</p>
        <Button variant="outline" onClick={onConnect}>
          Connect wallet
        </Button>
      </div>
    );
  if (!rows.length)
    return (
      <p className="account-quotes-empty">
        No quotes for this wallet and tenor.
      </p>
    );
  const local = deployment.chainId === 31337 || deployment.chainId === 31338;
  return (
    <div className="terminal-quotes">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Side</TableHead>
            <TableHead>Fixed APR</TableHead>
            <TableHead>Funding</TableHead>
            <TableHead>Remaining ({deployment.loanSymbol})</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const closed =
              ["cancelled", "expired"].includes(row.status) ||
              (row.status === "exhausted" && !row.revolving);
            return (
              <TableRow key={row.id}>
                <TableCell className={row.buy ? "bid-text" : "ask-text"}>
                  {row.revolving
                    ? "Revolving bid"
                    : row.buy
                      ? "Lend bid"
                      : "Borrow ask"}
                </TableCell>
                <TableCell>{aprLabel(row)}%</TableCell>
                <TableCell>
                  <FundingBadge source={row.fundingSource} />
                </TableCell>
                <TableCell>
                  {display(BigInt(row.remaining), deployment.loanDecimals)}
                </TableCell>
                <TableCell>{row.status}</TableCell>
                <TableCell>
                  {!closed && local ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onAction(row, "cancel")}
                      disabled={!!busy}
                    >
                      Cancel quote
                    </Button>
                  ) : null}
                  {closed && local && row.fundingSource === "blue" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onAction(row, "withdraw-blue")}
                      disabled={!!busy}
                    >
                      Withdraw Blue
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

export function MarketView({
  deployment,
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
  activityPanel,
  funds,
  onConnect,
  onQuoteAction,
}: {
  deployment: Deployment;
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
  activityPanel: ReactNode;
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
  const quoteScope = `${deployment.id}/${tenor}`;
  const [pagination, setPagination] = useState({ scope: quoteScope, page: 1 });
  const pageCount = Math.max(1, Math.ceil(active.length / QUOTES_PER_PAGE));
  const page =
    pagination.scope === quoteScope ? Math.min(pagination.page, pageCount) : 1;
  if (pagination.scope !== quoteScope || pagination.page !== page) {
    setPagination({ scope: quoteScope, page });
  }
  const pageStart = (page - 1) * QUOTES_PER_PAGE;
  const visibleQuotes = active.slice(pageStart, pageStart + QUOTES_PER_PAGE);
  const mine = [...(book?.bids ?? []), ...(book?.asks ?? [])].filter(
    (quote) => account?.toLowerCase() === quote.maker.toLowerCase(),
  );
  const choices = side === "borrow" ? bids : asks;
  const selected = choices.find((quote) => quote.id === chosen) ?? choices[0];
  const bestBid = bids.find((quote) => quote.indicatedAprWad !== null);
  const bestAsk = asks.find((quote) => quote.indicatedAprWad !== null);
  const bestBorrowApr = bestBid ? apr(bestBid) : null;
  const bestLendApr = bestAsk ? apr(bestAsk) : null;
  const bestBorrowApy = bids[0] ? quoteApy(bids[0]) : null;
  const bestLendApy = asks[0] ? quoteApy(asks[0]) : null;
  const apySpread =
    bestBorrowApy === null || bestLendApy === null
      ? null
      : bestLendApy - bestBorrowApy;
  const total = active.reduce((sum, row) => sum + capacity(row), 0n);
  const bookStatus =
    error ||
    (!loading && book?.snapshot.stale
      ? "Stale snapshot. Refresh the order book."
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
      defaultValue="quotes"
      className="terminal-account"
    >
      <TabsList
        aria-label="Market account views"
        className="terminal-account-tabs"
      >
        <TabsTrigger value="quotes" indicatorClassName="account-tab-indicator">
          Market quotes
        </TabsTrigger>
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
        <TabsTrigger
          value="activity"
          indicatorClassName="account-tab-indicator"
        >
          Activity
        </TabsTrigger>
      </TabsList>
      <TabsContent value="quotes">
        <div className="terminal-quotes">
          <Table className="market-quotes-table">
            <TableHeader>
              <TableRow>
                <TableHead>Side</TableHead>
                <TableHead>Fixed APR</TableHead>
                <TableHead>Available ({deployment.loanSymbol})</TableHead>
                <TableHead>Funding</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Maker</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleQuotes.map((quote) => (
                <TableRow key={quote.id}>
                  <TableCell>
                    <button
                      type="button"
                      className={quote.buy ? "bid-text" : "ask-text"}
                      onClick={() => selectQuote(quote)}
                    >
                      {quote.buy ? "Lend bid" : "Borrow ask"}
                    </button>
                  </TableCell>
                  <TableCell>{aprLabel(quote)}%</TableCell>
                  <TableCell>
                    {display(capacity(quote), deployment.loanDecimals)}
                  </TableCell>
                  <TableCell>
                    <FundingBadge source={quote.fundingSource} />
                  </TableCell>
                  <TableCell>
                    {expiresIn(
                      quote.expiry,
                      Number(book?.snapshot.timestamp ?? 0),
                    )}
                  </TableCell>
                  <TableCell>{short(quote.maker)}</TableCell>
                </TableRow>
              ))}
              {!active.length ? (
                <TableRow>
                  <TableCell colSpan={6}>
                    {loading
                      ? "Loading quotes…"
                      : error || "No active quotes for this tenor."}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
          {active.length > 0 ? (
            <nav
              className="quotes-pagination"
              aria-label="Market quotes pagination"
            >
              <span className="quotes-pagination-summary" role="status">
                {pageStart + 1}–
                {Math.min(pageStart + QUOTES_PER_PAGE, active.length)} of{" "}
                {active.length} quotes
              </span>
              <div className="quotes-pagination-controls">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  static
                  disabled={page === 1}
                  onClick={() =>
                    setPagination({ scope: quoteScope, page: page - 1 })
                  }
                >
                  <ChevronLeft data-icon="inline-start" aria-hidden="true" />
                  Previous
                </Button>
                <span className="quotes-pagination-page">
                  Page {page} of {pageCount}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  static
                  disabled={page === pageCount}
                  onClick={() =>
                    setPagination({ scope: quoteScope, page: page + 1 })
                  }
                >
                  Next
                  <ChevronRight data-icon="inline-end" aria-hidden="true" />
                </Button>
              </div>
            </nav>
          ) : null}
        </div>
      </TabsContent>
      <TabsContent value="my-quotes">
        <ManagedQuotes
          rows={mine}
          deployment={deployment}
          connected={!!account}
          busy={busy}
          onConnect={onConnect}
          onAction={onQuoteAction}
        />
      </TabsContent>
      <TabsContent value="positions">
        <div className="terminal-account-panel">{positionsPanel}</div>
      </TabsContent>
      <TabsContent value="activity">
        <div className="terminal-account-panel">{activityPanel}</div>
      </TabsContent>
    </Tabs>
  );

  return (
    <TradingMarket
      chainId={deployment.canonicalChainId}
      network={networkName(deployment.network)}
      deployment={deployment}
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
      forkFooter={accountPanel}
      forkMetrics={
        <>
          <div>
            <dt>Best borrow APR</dt>
            <dd>
              {bestBorrowApr === null ? "—" : `${bestBorrowApr.toFixed(2)}%`}
            </dd>
          </div>
          <div>
            <dt>Best lend APR</dt>
            <dd>{bestLendApr === null ? "—" : `${bestLendApr.toFixed(2)}%`}</dd>
          </div>
          <div>
            <dt>Quoted liquidity</dt>
            <dd>
              {compact(Number(formatUnits(total, deployment.loanDecimals)))}{" "}
              <span>{deployment.loanSymbol}</span>
            </dd>
          </div>
        </>
      }
    >
      <section className="terminal-book" aria-labelledby="order-book-title">
        <header className="terminal-section-heading book-heading">
          <div className="book-heading-summary">
            <h2 id="order-book-title">Order book</h2>
            <div className="book-liquidity-legend">
              <span className="book-side-label book-lend">Lend liquidity</span>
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
            aria-label="Refresh order book"
            aria-busy={loading}
            title="Refresh order book"
            onClick={onRefresh}
            disabled={loading}
          >
            <RefreshCw size={16} className={loading ? "spin" : undefined} />
          </button>
        </header>
        <div className="book-content">
          <div className="book-columns" aria-hidden="true">
            <span title="Annualized yield compounded over the quote tenor, before fees">
              APY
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
            <strong title="Difference between best lend and borrow APY, in percentage points">
              {apySpread === null ? "—" : `${apySpread.toFixed(2)}%`}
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
            side={side}
            deployment={deployment}
            tenor={tenor}
            tenorControl={tenorControl}
            busy={
              busy ||
              (loading && side === "borrow" ? "Loading collateral price…" : "")
            }
            onCreate={onCreate}
          />
        ) : (
          <QuoteTicket
            key={selected?.id ?? side}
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
    </TradingMarket>
  );
}
