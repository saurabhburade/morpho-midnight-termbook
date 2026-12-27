import { formatUnits } from "viem";
import { MidnightAccount } from "./midnight-account";
import { rateLabel } from "./book-depth";
import { depthRows } from "./midnight-order";
import { skipToken, useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { BookAmount, BookLevelsSkeleton } from "./book-amount";
import { closestRateMarket } from "./market-rate";
import { rollingTenors } from "./tenor-control";
import { DAY, short, compact } from "./market";
import { type BlueMarket, pairKey, readMarketBook } from "./market-catalog";
import { midnightCatalog } from "./market-route";
import { MarketPicker, type SelectedProductBook } from "./market-picker";
import { MarketLineChart } from "./market-line-chart";
import { MarketParameters } from "./market-parameters";

function PublicBookLevels({
  levels,
  side,
  decimals,
  showEmpty,
  loading,
}: {
  levels: ReturnType<typeof depthRows>;
  side: "bid" | "ask";
  decimals?: number;
  showEmpty: boolean;
  loading: boolean;
}) {
  const levelsRef = useRef<HTMLElement>(null);
  const title = side === "bid" ? "Borrow liquidity" : "Lend liquidity";
  const visible = side === "ask" ? [...levels].reverse() : levels;
  useLayoutEffect(() => {
    const panel = levelsRef.current;
    if (side === "ask" && panel && levels.length) {
      panel.scrollTop = panel.scrollHeight;
    }
  }, [side, levels.length]);
  const largest = levels.at(-1)?.total ?? 0n;
  return (
    <section
      ref={levelsRef}
      className={`book-levels level-${side}`}
      aria-label={title}
    >
      {loading ? (
        <BookLevelsSkeleton />
      ) : visible.length ? (
        visible.map((level) => (
          <div
            className="book-level"
            key={level.label}
            style={
              {
                "--depth": largest
                  ? `${Number((level.total * 100n) / largest)}%`
                  : "0%",
              } as CSSProperties
            }
          >
            <strong>{level.label}</strong>
            <BookAmount value={level.size} decimals={decimals} fixed />
            <BookAmount value={level.total} decimals={decimals} fixed />
          </div>
        ))
      ) : showEmpty ? (
        <p className="levels-empty">No active {title.toLowerCase()}</p>
      ) : null}
    </section>
  );
}

export function TradingMarket({
  chainId,
  network,
  productBook,
  selected,
  loading = false,
  disabled,
  forkMetrics,
  forkLiquidity,
  forkChart,
  forkFooter,
  forkBook,
  forkTicket,
}: {
  chainId: number;
  network: string;
  productBook?: SelectedProductBook;
  selected?: BlueMarket;
  loading?: boolean;
  disabled?: boolean;
  forkMetrics?: ReactNode;
  forkLiquidity?: ReactNode;
  forkChart?: ReactNode;
  forkFooter?: ReactNode;
  forkBook?: ReactNode;
  forkTicket?: ReactNode;
}) {
  const deployment = productBook?.deployment;
  const midnight = useQuery({
    ...midnightCatalog(selected),
    enabled: !!selected && !deployment,
    refetchInterval: 60000,
  });
  const match =
    selected && midnight.data?.find((p) => p.id === pairKey(selected));
  const now = Math.floor(Date.now() / 1000);
  const market = closestRateMarket(
    match?.terms ?? [],
    30 * DAY,
    now,
    rollingTenors,
  );
  const seconds = market ? market.maturity - now : 0;

  const marketId = market?.market_id;
  const book = useQuery({
    queryKey: ["midnight-book", chainId, marketId],
    queryFn: marketId
      ? ({ signal }) => readMarketBook(marketId, signal)
      : skipToken,
    retry: false,
    staleTime: 10_000,
    refetchInterval: 15000,
  });
  const loan = selected
    ? selected.loan.symbol || short(selected.loanToken)
    : deployment?.loanSymbol;
  const decimals = selected?.loan.decimals;
  const collateral = selected
    ? selected.collateral.symbol || short(selected.collateralToken)
    : deployment
      ? deployment.collateralSymbol
      : undefined;
  const bids = depthRows(book.data?.bids ?? [], seconds);
  const asks = depthRows(book.data?.asks ?? [], seconds);
  const total = (bids.at(-1)?.total ?? 0n) + (asks.at(-1)?.total ?? 0n);
  const bestBid = bids[0]?.entries[0];
  const bestAsk = asks[0]?.entries[0];
  const bid = bestBid?.apr;
  const ask = bestAsk?.apr;
  const spread = bid != null && ask != null ? bid - ask : null;
  const publicView = loading || (!!selected && !deployment);
  const pending = loading || (publicView && midnight.isPending);
  const loadingBook = pending || book.isLoading;
  const bookStatus = book.isError ? "Market Loan Book unavailable." : "";

  const marketHeader = (
    <header className="market-strip">
      {loading ? (
        <div className="market-picker-trigger" aria-hidden="true">
          <span className="market-picker-trigger-copy market-pair-placeholder">
            <span className="market-picker-trigger-pair">
              <span className="market-token-pair">
                <span className="market-placeholder token-icon" />
                <span className="market-placeholder token-icon" />
              </span>
              <span className="market-placeholder" />
            </span>
            <span>
              <span className="market-placeholder" />
            </span>
          </span>
        </div>
      ) : (
        <MarketPicker
          chainId={chainId}
          network={network}
          productBook={productBook}
          selectedId={selected?.id}
          loanToken={selected?.loanToken ?? deployment?.loanToken}
          collateralToken={
            selected?.collateralToken ?? deployment?.wrappedCollateral
          }
          lltv={selected?.lltv}
          loan={loan}
          collateral={collateral}
          maturity={market?.maturity}
          disabled={disabled}
        />
      )}
      {pending || market || forkMetrics ? (
        <dl className="market-metrics">
          {publicView ? (
            <>
              <div>
                <dt>Best borrow APR</dt>
                <dd>
                  {loadingBook ? (
                    <span className="market-placeholder" />
                  ) : (
                    rateLabel(bid ?? null)
                  )}
                </dd>
              </div>
              <div>
                <dt>Best lend APR</dt>
                <dd>
                  {loadingBook ? (
                    <span className="market-placeholder" />
                  ) : (
                    rateLabel(ask ?? null)
                  )}
                </dd>
              </div>
            </>
          ) : (
            forkMetrics
          )}
        </dl>
      ) : null}
      <MarketParameters
        selected={selected}
        deployment={deployment}
        loading={loading}
      >
        {publicView ? (
          <div>
            <dt>Quoted liquidity</dt>
            <dd>
              {loadingBook ? (
                <span className="market-placeholder" />
              ) : book.data && selected ? (
                compact(Number(formatUnits(total, selected.loan.decimals)))
              ) : (
                "0.00"
              )}{" "}
              {!loadingBook && <span>{loan}</span>}
            </dd>
          </div>
        ) : (
          forkLiquidity
        )}
      </MarketParameters>
    </header>
  );
  const marketChart =
    forkChart ??
    (pending || market ? (
      <MarketLineChart chainId={chainId} market={market} />
    ) : selected ? (
      <div className="book-empty holdings-empty" role="status">
        <strong>
          {midnight.isError
            ? "Midnight markets unavailable."
            : "No active Midnight market for this pair."}
        </strong>
        <span>
          Blue market · {short(selected.id)} · {selected.lltv} LLTV
        </span>
      </div>
    ) : null);
  const marketBook = publicView ? (
    <section
      key={marketId}
      className="terminal-book public-market-book"
      aria-labelledby="public-book-title"
    >
      <header className="terminal-section-heading book-heading">
        <div className="book-heading-summary">
          <h2 id="public-book-title">Loan Book</h2>
          <div className="book-liquidity-legend">
            <span className="book-side-label book-lend">Lend liquidity</span>
            <span className="book-side-label book-borrow">
              Borrow liquidity
            </span>
          </div>
        </div>
        <span className="book-heading-status" role="status" title={bookStatus}>
          {bookStatus}
        </span>
        <button
          type="button"
          className="icon-button"
          aria-label="Refresh Loan Book"
          onClick={() =>
            marketId ? void book.refetch() : void midnight.refetch()
          }
          disabled={pending || book.isFetching}
        >
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="book-content" aria-busy={loadingBook}>
        <div className="book-columns">
          <span>APR</span>
          <span>Size {loan && `(${loan})`}</span>
          <span>Total {loan && `(${loan})`}</span>
        </div>
        <PublicBookLevels
          side="ask"
          levels={asks}
          decimals={decimals}
          loading={loadingBook}
          showEmpty={!!book.data}
        />
        <div className="book-divider">
          {loadingBook ? (
            <Skeleton className="market-placeholder" aria-hidden="true" />
          ) : (
            <strong>{rateLabel(spread)}</strong>
          )}
          <span>Spread</span>
        </div>
        <PublicBookLevels
          side="bid"
          levels={bids}
          decimals={decimals}
          loading={loadingBook}
          showEmpty={!!book.data}
        />
      </div>
    </section>
  ) : (
    forkBook
  );
  const accountPanel = publicView ? (
    <MidnightAccount
      pair={selected}
      pending={pending}
      id={marketId}
      book={book.data}
      seconds={seconds}
    />
  ) : (
    forkFooter
  );
  return (
    <div className="terminal" aria-busy={pending || undefined}>
      <div className="market-terminal-layout">
        <div className="market-terminal-main">
          <div className="market-terminal-surface">
            <div className="market-terminal-body">
              <div className="terminal-market">
                {marketHeader}
                {marketChart}
              </div>
              {marketBook}
            </div>
          </div>
          {accountPanel && (
            <div className="market-terminal-account">{accountPanel}</div>
          )}
        </div>
        {forkTicket && (
          <aside
            className="market-terminal-sidebar"
            aria-label="Borrow and lend"
          >
            {forkTicket}
          </aside>
        )}
      </div>
    </div>
  );
}
