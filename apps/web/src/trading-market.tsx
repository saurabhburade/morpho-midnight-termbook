import { formatUnits } from "viem";
import { MidnightTicket, type Draft } from "./midnight-ticket";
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
  useState,
} from "react";
import { BookAmount } from "./book-amount";
import { closestRateMarket } from "./market-rate";
import { rollingTenors } from "./tenor-control";
import { DAY, short, compact, type Deployment } from "./market";
import { type BlueMarket, pairKey, readMarketBook } from "./market-catalog";
import { navigateMarket, midnightCatalog } from "./market-route";
import { MarketPicker } from "./market-picker";
import { MarketLineChart } from "./market-line-chart";
import { MarketParameters } from "./market-parameters";

function PublicBookLevels({
  levels,
  side,
  decimals,
  showEmpty,
  loading,
  select,
}: {
  levels: ReturnType<typeof depthRows>;
  select: (draft: Draft) => void;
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
        [1, 2, 3, 4, 5, 6].map((row) => (
          <div className="book-level" key={row} aria-hidden="true">
            <span className="market-placeholder" />
            <span className="market-placeholder" />
            <span className="market-placeholder" />
          </div>
        ))
      ) : visible.length ? (
        visible.map((level) => (
          <button
            type="button"
            onClick={() =>
              select({
                side: side === "bid" ? "borrow" : "lend",
                type: "market",
                value: formatUnits(level.total, decimals ?? 18),
              })
            }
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
          </button>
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
  deployment,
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
  deployment?: Deployment;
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
  const midnight = useQuery({
    ...midnightCatalog(selected),
    enabled: !!selected && !deployment,
    refetchInterval: 60000,
  });
  const match =
    selected && midnight.data?.find((p) => p.id === pairKey(selected));
  const [tenor, setTenor] = useState(30 * DAY);
  const now = Math.floor(Date.now() / 1000);
  // Fixed-date Midnight books are references for the rolling preview.
  const market = closestRateMarket(match?.terms ?? [], tenor || 30 * DAY, now, [
    ...rollingTenors,
    tenor || 30 * DAY,
  ]);
  const seconds = market ? market.maturity - now : 0;
  const [draft, change] = useState<Draft>({
    type: "market",
    side: "lend",
    value: "",
  });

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
          onSelectFork={selected ? () => navigateMarket() : undefined}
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
      <div className="book-content">
        <div className="book-columns">
          <span>APR</span>
          <span>Size {loan && `(${loan})`}</span>
          <span>Total {loan && `(${loan})`}</span>
        </div>
        <PublicBookLevels
          side="ask"
          levels={asks}
          select={change}
          decimals={decimals}
          loading={loadingBook}
          showEmpty={!!book.data}
        />
        <div className="book-divider">
          <strong>
            {loadingBook ? (
              <span className="market-placeholder" />
            ) : (
              rateLabel(spread)
            )}
          </strong>
          <span>Spread</span>
        </div>
        <PublicBookLevels
          side="bid"
          levels={bids}
          select={change}
          decimals={decimals}
          loading={loadingBook}
          showEmpty={!!book.data}
        />
      </div>
    </section>
  ) : (
    forkBook
  );
  const ticket = publicView ? (
    <MidnightTicket
      pair={selected}
      pending={pending}
      market={market}
      tenor={tenor}
      onTerm={setTenor}
      draft={draft}
      change={change}
      seconds={seconds}
      loadingBook={loadingBook}
      bookStatus={bookStatus}
      top={
        book.isError
          ? undefined
          : (draft.side === "borrow" ? bestBid : bestAsk)?.price
      }
    />
  ) : (
    forkTicket
  );
  const accountPanel = publicView ? (
    <MidnightAccount
      pair={selected}
      pending={pending}
      id={marketId}
      book={book.data}
      seconds={seconds}
      select={change}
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
        {ticket && (
          <aside
            className="market-terminal-sidebar"
            aria-label="Borrow and lend"
          >
            {ticket}
          </aside>
        )}
      </div>
    </div>
  );
}
