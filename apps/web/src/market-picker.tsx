import { Popover } from "@base-ui/react/popover";
import { skipToken, useQueries, useQuery } from "@tanstack/react-query";
import {
  ArrowDownUp,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Search,
  X,
} from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { type Book, DAY, type Deployment, maturityDate, short } from "./market";
import { rateLabel } from "./book-depth";
import { bookAprs, fillableBookQuotes, readProductBook } from "./order-book";
import {
  type BlueMarket,
  configuredMarkets,
  readLiquidity,
  pairKey,
  withProductBooks,
  pickerMarkets,
  marketPriceLabel,
  readLastFillPrice,
  readMarketBooks,
} from "./market-catalog";
import { Token } from "./token";

import {
  useListedBooks,
  midnightCatalog,
  navigateMarket,
} from "./market-route";

type PairTokens = {
  chainId: number;
  loanToken?: string;
  collateralToken?: string;
};
export type SelectedProductBook = {
  deployment: Deployment;
  tenor: number;
  book: Book | null;
};
type PickerProps = PairTokens & {
  network: string;
  selectedId?: string;
  loan?: string;
  collateral?: string;
  maturity?: number;
  disabled?: boolean;
  lltv?: string;
  productBook?: SelectedProductBook;
};

const liquidityFormat = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumSignificantDigits: 4,
});
const pageSize = 12;
function MarketPair({
  loan,
  collateral,
  chainId,
  loanToken,
  collateralToken,
}: PairTokens & {
  loan: string;
  collateral?: string;
}) {
  const label = collateral ? `${loan} / ${collateral}` : loan;
  return (
    <>
      <span className="market-token-pair">
        <Token symbol={loan} chainId={chainId} address={loanToken} />
        {collateral ? (
          <Token
            symbol={collateral}
            chainId={chainId}
            address={collateralToken}
          />
        ) : null}
      </span>
      <strong title={label}>{label}</strong>
    </>
  );
}

function spreadLabel(bid: bigint | null, ask: bigint | null) {
  return marketPriceLabel(bid === null || ask === null ? null : ask - bid);
}

function pickerAprLabel(rate: number | null) {
  return rate === null ? "0.00" : rateLabel(rate);
}

function usePickerData(
  chainId: number,
  open: boolean,
  deployment?: Deployment,
) {
  const profiles = useListedBooks();
  const pairs = withProductBooks(
    configuredMarkets(chainId),
    deployment ? [deployment, ...profiles] : profiles,
  );
  const previews = [
    ...new Map(
      pairs.filter((p) => !p.productBook).map((p) => [pairKey(p), p]),
    ).values(),
  ];
  const results = useQueries({
    queries: open ? previews.map(midnightCatalog) : [],
  });
  const midnight = new Map(
    results.flatMap((result, index) => {
      const key = pairKey(previews[index]);
      const match = result.data?.find((p) => p.id === key);
      return match ? [[key, match.market] as const] : [];
    }),
  );
  return pickerMarkets(pairs, midnight).map(({ pair, market }) => {
    const addresses = [pair.loanToken, pair.collateralToken];
    const metadata = [pair.loan, pair.collateral];
    const [loan, collateral] = addresses.map(
      (address, index) => metadata[index]?.symbol || short(address),
    );
    return {
      pair,
      loan,
      market,
      collateral,
      keywords: [
        pair.id,
        market?.market_id,
        pair.lltv,
        ...addresses,
        ...metadata.flatMap((token) =>
          token ? [token.symbol, token.name] : [],
        ),
      ]
        .join(" ")
        .toLowerCase(),
    };
  });
}

// Mount only the upcoming page's unique tokens. This warms the browser image cache.
function PageIcons({
  rows,
  chainId,
}: {
  chainId: number;
  rows: ReturnType<typeof usePickerData>;
}) {
  const assets = new Map(
    rows.flatMap(({ pair }) =>
      [pair.loan, pair.collateral].map(
        (asset) => [asset.address.toLowerCase(), asset.symbol] as const,
      ),
    ),
  );
  return (
    <span hidden aria-hidden="true">
      {Array.from(assets, ([address, symbol]) => (
        <Token
          key={address}
          address={address}
          symbol={symbol}
          chainId={chainId}
        />
      ))}
    </span>
  );
}

export function MarketPicker(props: PickerProps) {
  const { loan, collateral, maturity, disabled } = props;
  const [open, setOpen] = useState(false);
  const rows = usePickerData(
    props.chainId,
    open,
    props.productBook?.deployment,
  );
  const searchRef = useRef<HTMLInputElement>(null);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <PageIcons chainId={props.chainId} rows={rows.slice(0, pageSize)} />
      <Popover.Trigger
        className="market-picker-trigger"
        aria-label="Select a Blue market"
        disabled={disabled}
      >
        <span className="market-picker-trigger-copy">
          <span className="market-picker-trigger-pair">
            {loan ? (
              <MarketPair
                loan={loan}
                collateral={collateral}
                chainId={props.chainId}
                loanToken={props.loanToken}
                collateralToken={props.collateralToken}
              />
            ) : (
              <strong>Browse Blue markets</strong>
            )}
          </span>
          {maturity ? null : props.lltv ? (
            <span title={`Blue · ${props.lltv} LLTV · ${props.selectedId}`}>
              {`Blue · ${props.lltv} LLTV`}
            </span>
          ) : loan ? (
            <span>Fork trading</span>
          ) : null}
        </span>
        <ChevronDown
          className="market-picker-chevron"
          size={15}
          aria-hidden="true"
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          className="market-picker-positioner"
          align="start"
          sideOffset={8}
          collisionPadding={12}
        >
          <Popover.Popup
            className="market-picker"
            aria-label={`Blue markets on ${props.network}`}
            initialFocus={searchRef}
          >
            <MarketPickerList
              {...props}
              rows={rows}
              searchRef={searchRef}
              onSelect={(selection) => {
                navigateMarket(selection.pair.id, selection.pair.chainId);
                setOpen(false);
              }}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function MarketPickerList({
  rows,
  chainId,
  selectedId,
  searchRef,
  onSelect,
  productBook,
}: Pick<PickerProps, "chainId" | "selectedId" | "productBook"> & {
  rows: ReturnType<typeof usePickerData>;
  onSelect: (row: { pair: BlueMarket }) => void;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
  const listId = useId();
  const rowsRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [highlight, setHighlight] = useState<string>();
  const terms = search
    .toLowerCase()
    .split(/[\s/+]+/)
    .filter(Boolean);
  const matches = rows.filter(({ keywords }) =>
    terms.every((term) => keywords.includes(term)),
  );
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const start = currentPage * pageSize;
  const visible = matches.slice(start, start + pageSize);
  const liquidity = useQueries({
    queries: visible.map(({ pair }) => ({
      queryKey: ["blue-liquidity", chainId, pair.id, pair.loan.decimals],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        readLiquidity(pair, signal),
      staleTime: 60000,
      retry: false,
    })),
  });
  const ids = visible.map(({ pair }) => pair.id);
  const highlighted = ids.includes(highlight ?? "") ? highlight : undefined;
  const marketIds = [
    ...new Set(
      visible.flatMap(({ market }) => (market ? [market.market_id] : [])),
    ),
  ];
  const quotePage = marketIds.join(",");
  const [requestedPage, setRequestedPage] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setRequestedPage(quotePage), 180);
    return () => window.clearTimeout(timer);
  }, [quotePage]);
  const requestedIds = requestedPage === quotePage ? marketIds : [];
  const books = useQuery({
    queryKey: ["midnight-top-of-book", chainId, requestedIds],
    queryFn: ({ signal }) => readMarketBooks(chainId, requestedIds, signal),
    enabled: requestedIds.length > 0,
    retry: false,
    staleTime: 10_000,
  });
  const fills = useQueries({
    queries: requestedIds.map((id) => ({
      queryKey: ["midnight-last-fill", chainId, id],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        readLastFillPrice(id, signal),
      retry: false,
      staleTime: 30_000,
    })),
  });
  const fillsByMarket = new Map(
    requestedIds.map((id, index) => [id, fills[index].data]),
  );
  const productTenors = visible.map(({ pair }) => {
    const { productBook: deployment } = pair;
    const tenor = productBook?.tenor;
    return tenor !== undefined && deployment?.tenors.includes(tenor)
      ? tenor
      : deployment?.tenors[0];
  });
  const productBooks = useQueries({
    queries: visible.map(({ pair }, index) => {
      const { productBook: deployment } = pair;
      const tenor = productTenors[index];
      return {
        queryKey: [
          "picker-product-book",
          chainId,
          pair.id,
          deployment?.id,
          tenor,
        ],
        queryFn:
          deployment &&
          deployment.id !== productBook?.deployment.id &&
          tenor !== undefined
            ? ({ signal }: { signal: AbortSignal }) =>
                readProductBook(deployment.id, tenor, signal)
            : skipToken,
        retry: false,
        staleTime: 10_000,
        refetchInterval: 15_000,
      };
    }),
  });

  function goToPage(next: number) {
    setPage(next);
    setHighlight(undefined);
    rowsRef.current?.scrollTo({ top: 0 });
  }

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !visible.length) return;
    const current = ids.indexOf(highlighted ?? "");
    if (event.key === "Enter") {
      event.preventDefault();
      onSelect(visible[Math.max(0, current)]);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next =
        current < 0 && step < 0
          ? ids.length - 1
          : (current + step + ids.length) % ids.length;
      const id = ids[next];
      setHighlight(id);
      document
        .getElementById(`${listId}-${id}`)
        ?.scrollIntoView({ block: "nearest" });
    }
  }

  return (
    <>
      <PageIcons
        chainId={chainId}
        rows={matches.slice(start + pageSize, start + 2 * pageSize)}
      />
      <div className="market-picker-search">
        <label className="market-picker-field">
          <Search size={16} aria-hidden="true" />
          <input
            ref={searchRef}
            type="text"
            role="combobox"
            autoComplete="off"
            spellCheck={false}
            placeholder="Search pair, token or market ID"
            aria-label="Search pair, token or market ID"
            aria-autocomplete="list"
            aria-expanded={true}
            aria-controls={listId}
            aria-activedescendant={
              highlighted ? `${listId}-${highlighted}` : undefined
            }
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              goToPage(0);
            }}
            onKeyDown={onSearchKey}
          />
        </label>
        <Popover.Close
          className="market-picker-icon"
          aria-label="Close market picker"
        >
          <X size={16} />
        </Popover.Close>
      </div>
      <div className="market-picker-main" ref={rowsRef}>
        {visible.length ? (
          <div className="market-picker-columns" aria-hidden="true">
            <span>Pair</span>
            <span title="Available Blue liquidity in loan tokens">
              Liquidity
            </span>
            <span title="Loan assets received by the seller per unit">
              Last fill
            </span>
            <span title="Best bid, shown as fixed APR for TermProduct">
              Best bid
            </span>
            <span title="Best ask, shown as fixed APR for TermProduct">
              Best ask
            </span>
            <span title="Gap between the best bid and ask">Spread</span>
          </div>
        ) : null}
        <div id={listId} role="listbox" aria-label="Blue markets">
          {visible.map((row, index) => {
            const amount = liquidity[index].data;
            const { loan, collateral, pair } = row;
            const { id } = pair;
            const marketId = row.market?.market_id ?? "";
            const { bid = null, ask = null } = books.data?.[marketId] ?? {};
            const activeProduct =
              productBook && productBook.deployment.id === pair.productBook?.id;
            const tenor = activeProduct
              ? productBook.tenor
              : productTenors[index];
            const productRates = pair.productBook
              ? bookAprs(
                  fillableBookQuotes(
                    activeProduct ? productBook.book : productBooks[index].data,
                  ),
                )
              : null;
            const selected = id === selectedId;
            return (
              <button
                id={`${listId}-${id}`}
                key={id}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={selected}
                className="market-picker-row"
                data-highlighted={id === highlighted}
                title={
                  tenor !== undefined
                    ? `TermProduct · ${tenor / DAY} day tenor`
                    : row.market
                      ? `Blue ${id} · Midnight prices for ${maturityDate(row.market.maturity)}`
                      : `Blue ${id} · Market data`
                }
                onClick={() => onSelect(row)}
              >
                <span className="market-picker-identity">
                  <span className="market-picker-pair">
                    <MarketPair
                      loan={loan}
                      collateral={collateral}
                      chainId={chainId}
                      loanToken={pair.loanToken}
                      collateralToken={pair.collateralToken}
                    />
                  </span>
                  <span className="market-picker-maturity">
                    {pair.productBook ? "TermProduct · " : ""}
                    {pair.lltv} LLTV · {short(id)}
                  </span>
                </span>
                <span className="market-picker-price market-picker-tvl">
                  <span className="market-picker-price-label">Liquidity</span>
                  {amount == null
                    ? "—"
                    : liquidityFormat.format(Number(amount))}
                </span>
                <span className="market-picker-price">
                  <span className="market-picker-price-label">Last fill</span>
                  {marketPriceLabel(fillsByMarket.get(marketId))}
                </span>
                <span className="market-picker-price bid-text">
                  <span className="market-picker-price-label">Best bid</span>
                  {productRates
                    ? pickerAprLabel(productRates.bid)
                    : marketPriceLabel(bid)}
                </span>
                <span className="market-picker-price ask-text">
                  <span className="market-picker-price-label">Best ask</span>
                  {productRates
                    ? pickerAprLabel(productRates.ask)
                    : marketPriceLabel(ask)}
                </span>
                <span className="market-picker-price market-picker-spread">
                  <span className="market-picker-price-label">Spread</span>
                  {productRates
                    ? pickerAprLabel(productRates.spread)
                    : spreadLabel(bid, ask)}
                </span>
                {selected ? (
                  <Check
                    className="market-picker-check"
                    size={17}
                    aria-hidden="true"
                  />
                ) : null}
              </button>
            );
          })}
        </div>
        {!visible.length ? (
          <div className="market-picker-status" role="status">
            {rows.length
              ? "No matching pairs."
              : "No configured markets on this network."}
          </div>
        ) : null}
      </div>
      <div
        className="market-picker-footer"
        data-paginated={matches.length > pageSize}
      >
        <div className="market-picker-keys" aria-hidden="true">
          <span>
            <kbd>
              <ArrowDownUp size={13} />
            </kbd>{" "}
            Navigate
          </span>
          <span>
            <kbd>Enter</kbd> Select
          </span>
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </div>
        {matches.length > pageSize ? (
          <div className="market-picker-pages">
            <button
              type="button"
              className="market-picker-icon"
              aria-label="Previous pairs"
              disabled={currentPage === 0}
              onClick={() => goToPage(currentPage - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <span>
              {start + 1}–{start + visible.length} of {matches.length}
            </span>
            <button
              type="button"
              className="market-picker-icon"
              aria-label="Next pairs"
              disabled={currentPage === lastPage}
              onClick={() => goToPage(currentPage + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
