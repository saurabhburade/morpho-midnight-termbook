import { formatUnits } from "viem";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import { readMorpho, readMorphoPages } from "./morpho-api";

type CatalogMarket = {
  total_units?: string;
  listed: boolean;
  market_id: string;
  maturity: number;
  loan_token: string;
  collaterals: { token: string; lltv: string }[];
};

export type MidnightTerm = Pick<
  CatalogMarket,
  "market_id" | "maturity" | "total_units"
> & {
  lltv: string;
};
type ListedPair = {
  id: string;
  loanToken: string;
  collateralToken: string;
  market: MidnightTerm;
  terms: MidnightTerm[];
};

export type BlueMarket = {
  id: string;
  chainId: number;
  loanToken: string;
  collateralToken: string;
  lltv: string;
  lltvWad: string;
  tvlUsd: number | null;
  loan: BlueAsset;
  collateral: BlueAsset;
};

type BlueAsset = {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  price?: { usd: number | null } | null;
};
type BlueRow = {
  marketId: string;
  listed: boolean;
  loanAsset: BlueAsset;
  collateralAsset: BlueAsset | null;
  lltv: string;
  state: {
    liquidityAssetsUsd: number | null;
    collateralAssetsUsd: number | null;
  } | null;
};

const blueQuery = `query BlueMarkets($chain: Int!, $skip: Int!) {
  markets(first: 500, skip: $skip, where: {chainId_in: [$chain], listed: true}) {
    pageInfo { countTotal }
    items {
      marketId listed lltv
      loanAsset { address symbol name decimals price {usd} }
      collateralAsset { address symbol name decimals price {usd} }
      state { liquidityAssetsUsd collateralAssetsUsd }
    }
  }
}`;

const percent = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 3,
});

export async function listBlueMarkets(
  chainId: number,
  signal: AbortSignal,
): Promise<BlueMarket[]> {
  const markets: BlueMarket[] = [];
  let skip = 0;
  for (;;) {
    const response = await fetch("https://api.morpho.org/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: blueQuery,
        variables: { chain: chainId, skip },
      }),
      signal,
    });
    if (!response.ok) throw new Error(`Morpho API returned ${response.status}`);
    const result: {
      data?: {
        markets: { items: BlueRow[]; pageInfo: { countTotal: number } };
      };
      errors?: unknown[];
    } = await response.json();
    if (result.errors?.length || !result.data?.markets)
      throw new Error("Couldn’t load Blue markets.");
    const { items, pageInfo } = result.data.markets;
    for (const row of items) {
      // Idle markets have no collateral pair to trade.
      if (row.listed !== true || !row.collateralAsset) continue;
      const liquidity = row.state?.liquidityAssetsUsd;
      const collateral = row.state?.collateralAssetsUsd;
      markets.push({
        id: row.marketId.toLowerCase(),
        chainId,
        loanToken: row.loanAsset.address.toLowerCase(),
        collateralToken: row.collateralAsset.address.toLowerCase(),
        loan: row.loanAsset,
        collateral: row.collateralAsset,
        lltvWad: row.lltv,
        lltv: percent.format(Number(formatUnits(BigInt(row.lltv), 18))),
        tvlUsd:
          liquidity == null || collateral == null
            ? null
            : liquidity + collateral,
      });
    }
    skip += items.length;
    if (!items.length || skip >= pageInfo.countTotal) break;
  }
  return markets.sort(
    (a, b) => (b.tvlUsd ?? -1) - (a.tvlUsd ?? -1) || a.id.localeCompare(b.id),
  );
}

export function pairKey(
  pair: Pick<BlueMarket, "loanToken" | "collateralToken">,
) {
  return `${pair.loanToken}:${pair.collateralToken}`;
}

export function pickerMarkets(
  blue: BlueMarket[],
  midnight:
    | ReadonlyMap<string, Pick<MidnightTerm, "market_id" | "maturity">>
    | undefined,
  midnightOnly: boolean,
) {
  return blue.flatMap((pair) => {
    const market = midnight?.get(pairKey(pair));
    return midnightOnly && !market ? [] : [{ pair, market }];
  });
}

export type MarketBookLevel = {
  tick: number;
  price: string;
  units: string;
  assets: string;
};
export type MarketBook = {
  market_id: string;
  bids: MarketBookLevel[];
  asks: MarketBookLevel[];
};
type Fill = { data: { seller_assets: string; take_units: string } };

export async function listCatalogPairs(chainId: number, signal: AbortSignal) {
  const markets = await readMorphoPages<CatalogMarket>(
    "/midnight/markets",
    new URLSearchParams({
      chain_ids: String(chainId),
      active_only: "true",
      listed: "true",
      sort_by: "total_units",
      sort_direction: "desc",
      limit: "1000",
    }),
    signal,
  );
  const pairs = new Map<string, ListedPair>();
  for (const {
    listed,
    loan_token,
    collaterals,
    total_units,
    market_id,
    maturity,
  } of markets) {
    if (!listed) continue;
    const loanToken = loan_token.toLowerCase();
    for (const { token, lltv } of collaterals) {
      const collateralToken = token.toLowerCase();
      const id = `${loanToken}:${collateralToken}`;
      // The first match has the most outstanding units for this pair.
      const market = { market_id, maturity, lltv, total_units };
      const pair = pairs.get(id);
      if (pair) pair.terms.push(market);
      else {
        pairs.set(id, {
          id,
          loanToken,
          collateralToken,
          market,
          terms: [market],
        });
      }
    }
  }
  return [...pairs.values()];
}

export async function readMarketBook(marketId: string, signal: AbortSignal) {
  const { data } = await readMorpho<{ data: MarketBook }>(
    `/midnight/books/${marketId}`,
    new URLSearchParams({ depth: "50" }),
    signal,
  );
  return data;
}

export async function readMarketBooks(
  chainId: number,
  ids: string[],
  signal: AbortSignal,
) {
  const { data } = await readMorpho<{ data: MarketBook[] }>(
    "/midnight/books",
    new URLSearchParams({
      chain_ids: String(chainId),
      ids: ids.join(","),
      limit: String(ids.length),
    }),
    signal,
  );
  return Object.fromEntries(
    data.map(({ market_id, bids, asks }) => [
      market_id,
      {
        bid: bids[0] ? BigInt(bids[0].price) : null,
        ask: asks[0] ? BigInt(asks[0].price) : null,
      },
    ]),
  );
}

export async function readLastFillPrice(marketId: string, signal: AbortSignal) {
  const { data } = await readMorpho<{ data: Fill[] }>(
    `/midnight/markets/${marketId}/transactions`,
    new URLSearchParams({ event_types: "lend,borrow", limit: "1" }),
    signal,
  );
  const fill = data[0]?.data;
  if (fill?.take_units == null || fill.seller_assets == null) return null;
  const units = BigInt(fill.take_units);
  return units > 0n ? (BigInt(fill.seller_assets) * WAD) / units : null;
}

export function marketPriceLabel(price: bigint | null | undefined) {
  if (price == null) return "—";
  // Keep enough precision to distinguish nearby ticks at low prices.
  const formatted = Number(formatUnits(price, 18));
  return formatted === 0 || Math.abs(formatted) >= 0.001
    ? priceFormat.format(formatted)
    : formatted.toExponential(3);
}

const priceFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 3,
  maximumFractionDigits: 6,
});
