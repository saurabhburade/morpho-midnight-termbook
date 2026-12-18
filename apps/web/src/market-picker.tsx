import { Popover } from "@base-ui/react/popover";
import { useQueries, useQuery } from "@tanstack/react-query";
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
  useMemo,
  useRef,
  useState,
} from "react";
import { maturityDate, short } from "./market";
import {
  type BlueMarket,
  pickerMarkets,
  marketPriceLabel,
  readLastFillPrice,
  readMarketBooks,
} from "./market-catalog";
import { Token } from "./token";

import { blueCatalog, useMidnightPairs, navigateMarket } from "./market-route";

type PairTokens = {
  chainId: number;
  loanToken?: string;
  collateralToken?: string;
};
type PickerProps = PairTokens & {
  network: string;
  selectedId?: string;
  loan?: string;
  collateral?: string;
  maturity?: number;
  disabled?: boolean;
  lltv?: string;
  onSelectFork?: () => void;
};

const tvlFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 2,
});
const pageSize = 12;
const emptyPairs: BlueMarket[] = [];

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
  return bid === null || ask === null ? "—" : marketPriceLabel(ask - bid);
}

function usePickerData(chainId: number) {
  const [midnightOnly, setMidnightOnly] = useState(
    () => localStorage.getItem("midnight-only") !== "false",
  );
  const catalog = useQuery(blueCatalog(chainId));
  const midnight = useMidnightPairs(chainId);
  const pairs = catalog.data ?? emptyPairs;
  const rows = useMemo(
    () =>
      pickerMarkets(pairs, midnight.data, midnightOnly).map(
        ({ pair, market }) => {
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
        },
      ),
    [pairs, midnight.data, midnightOnly],
  );
  return { rows, catalog, midnight, midnightOnly, setMidnightOnly };
}

// Mount only the upcoming page's unique tokens. This warms both the metadata
// query cache and the browser's image cache without requesting books or fills.
function PageIcons({
  rows,
  chainId,
}: {
  chainId: number;
  rows: ReturnType<typeof usePickerData>["rows"];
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
  const { loan, collateral, maturity, disabled, onSelectFork } = props;
  const data = usePickerData(props.chainId);
  const [open, setOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <PageIcons chainId={props.chainId} rows={data.rows.slice(0, pageSize)} />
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
          {props.lltv ? (
            <span title={`Blue · ${props.lltv} LLTV · ${props.selectedId}`}>
              {maturity
                ? `Reference · ${maturityDate(maturity)}`
                : `Blue · ${props.lltv} LLTV`}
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
          <Popover.Popup className="market-picker" initialFocus={searchRef}>
            <MarketPickerList
              {...props}
              data={data}
              searchRef={searchRef}
              onSelect={(selection) => {
                navigateMarket(selection.pair.id);
                setOpen(false);
              }}
              onSelectFork={
                onSelectFork &&
                (() => {
                  onSelectFork();
                  setOpen(false);
                })
              }
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function MarketPickerList({
  data,
  chainId,
  network,
  selectedId,
  searchRef,
  onSelect,
  onSelectFork,
}: Pick<PickerProps, "chainId" | "network" | "selectedId" | "onSelectFork"> & {
  data: ReturnType<typeof usePickerData>;
  onSelect: (row: { pair: BlueMarket }) => void;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
  const listId = useId();
  const rowsRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [highlight, setHighlight] = useState<string>();
  const { rows, catalog, midnight, midnightOnly, setMidnightOnly } = data;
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
      queryKey: ["midnight-last-fill", id],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        readLastFillPrice(id, signal),
      retry: false,
      staleTime: 30_000,
    })),
  });
  const fillsByMarket = new Map(
    requestedIds.map((id, index) => [id, fills[index].data]),
  );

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
      <div className="market-picker-context">
        <Popover.Title>Blue markets · Midnight prices</Popover.Title>
        <span className="market-picker-network">{network}</span>
        <label className="market-picker-filter">
          <input
            type="checkbox"
            checked={midnightOnly}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              setMidnightOnly(checked);
              localStorage.setItem("midnight-only", String(checked));
              goToPage(0);
            }}
          />
          Midnight only
        </label>
        {onSelectFork ? (
          <button
            className="market-picker-fork"
            type="button"
            onClick={onSelectFork}
          >
            Back to markets
          </button>
        ) : null}
      </div>
      <div className="market-picker-main" ref={rowsRef}>
        {visible.length ? (
          <div className="market-picker-columns" aria-hidden="true">
            <span>Pair</span>
            <span title="Available loan liquidity plus posted collateral in USD">
              TVL ↓
            </span>
            <span title="Loan assets received by the seller per unit">
              Last fill
            </span>
            <span>Best bid</span>
            <span>Best ask</span>
            <span>Spread</span>
          </div>
        ) : null}
        <div id={listId} role="listbox" aria-label="Blue markets">
          {visible.map((row) => {
            const { loan, collateral, pair } = row;
            const { id } = pair;
            const marketId = row.market?.market_id ?? "";
            const { bid = null, ask = null } = books.data?.[marketId] ?? {};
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
                  row.market
                    ? `Blue ${id} · Midnight prices for ${maturityDate(row.market.maturity)}`
                    : `Blue ${id} · No active Midnight market`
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
                    {pair.lltv} LLTV · {short(id)}
                  </span>
                </span>
                <span className="market-picker-price market-picker-tvl">
                  <span className="market-picker-price-label">TVL</span>
                  {pair.tvlUsd == null ? "—" : tvlFormat.format(pair.tvlUsd)}
                </span>
                <span className="market-picker-price">
                  <span className="market-picker-price-label">Last fill</span>
                  {marketPriceLabel(fillsByMarket.get(marketId))}
                </span>
                <span className="market-picker-price bid-text">
                  <span className="market-picker-price-label">Best bid</span>
                  {marketPriceLabel(bid)}
                </span>
                <span className="market-picker-price ask-text">
                  <span className="market-picker-price-label">Best ask</span>
                  {marketPriceLabel(ask)}
                </span>
                <span className="market-picker-price market-picker-spread">
                  <span className="market-picker-price-label">Spread</span>
                  {spreadLabel(bid, ask)}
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
            {catalog.isError || (midnightOnly && midnight.isError) ? (
              <>
                Couldn’t load pairs.
                <button
                  type="button"
                  onClick={() => {
                    if (catalog.isError) void catalog.refetch();
                    if (midnight.isError) void midnight.refetch();
                  }}
                >
                  Retry
                </button>
              </>
            ) : catalog.isPending || (midnightOnly && midnight.isPending) ? (
              "Loading pairs…"
            ) : rows.length ? (
              "No matching pairs."
            ) : midnightOnly ? (
              "No listed Blue pairs with active Midnight markets on this network."
            ) : (
              "No listed Blue pairs on this network."
            )}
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
