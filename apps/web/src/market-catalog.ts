import type { Deployment } from "./market";
import { markets, type DisplayMarket } from "./config/markets";
import { formatUnits } from "viem";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import { readMorpho, readMorphoPages } from "./morpho-api";
import { PRICE_MAX_AGE_SECONDS } from "./portfolio-prices";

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

type BlueAsset = DisplayMarket["loan"] & { price?: { usd: number | null } };
export type BlueMarket = Omit<DisplayMarket, "loan" | "collateral" | "id"> & {
  id: string;
  productBook?: boolean;
  loanToken: string;
  collateralToken: string;
  lltv: string;
  loan: BlueAsset;
  collateral: BlueAsset;
};

const percent = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 3,
});
export function configuredMarkets(
  chainId?: number,
  entries = markets,
): BlueMarket[] {
  return entries
    .filter((row) => chainId === undefined || row.chainId === chainId)
    .map((row) => ({
      ...row,
      id: row.id.toLowerCase(),
      loanToken: row.loan.address.toLowerCase(),
      collateralToken: row.collateral.address.toLowerCase(),
      lltv: percent.format(Number(formatUnits(BigInt(row.lltvWad), 18))),
    }));
}

export function configuredToken(chainId?: number, address?: string) {
  if (!chainId || !address) return;
  const key = address.toLowerCase();
  for (const row of markets) {
    if (row.chainId !== chainId) continue;
    if (row.loan.address.toLowerCase() === key) return row.loan;
    if (row.collateral.address.toLowerCase() === key) return row.collateral;
  }
}

// A listing can label an existing verified deployment, never authorize a new one.
export function compatibleBook(pair: BlueMarket, d: Deployment) {
  return (
    d.canonicalChainId === pair.chainId &&
    d.tradingMarketId.toLowerCase() === pair.id &&
    d.loanToken.toLowerCase() === pair.loanToken &&
    d.wrappedCollateral.toLowerCase() === pair.collateralToken &&
    d.loanDecimals === pair.loan.decimals &&
    d.collateralDecimals === pair.collateral.decimals &&
    d.lltv === pair.lltvWad &&
    d.oracle?.toLowerCase() === pair.oracle.toLowerCase()
  );
}
export function withProductBooks(rows: BlueMarket[], profiles: Deployment[]) {
  return rows.map((pair) => ({
    ...pair,
    productBook: profiles.some((d) => compatibleBook(pair, d)),
  }));
}

export async function readDisplayPrice(
  chainId: number,
  address: string,
  signal: AbortSignal,
) {
  const { data } = await readMorpho<{
    data: {
      chain_id: number;
      address: string;
      price: number;
      timestamp: string;
    };
  }>(`/tokens/${chainId}:${address}/price`, new URLSearchParams(), signal);
  const age = Date.now() / 1000 - Number(data.timestamp);
  if (
    data.chain_id !== chainId ||
    data.address.toLowerCase() !== address ||
    !Number.isFinite(data.price) ||
    data.price <= 0 ||
    !Number.isFinite(age) ||
    age < -60 ||
    age > PRICE_MAX_AGE_SECONDS
  )
    throw Error("Invalid market price");
  return data.price;
}

export async function readLiquidity(pair: BlueMarket, signal: AbortSignal) {
  const { data } = await readMorpho<{ data: { market_liquidity: string } }>(
    `/blue/markets/${pair.chainId}:${pair.id}/liquidity`,
    new URLSearchParams(),
    signal,
  );
  return formatUnits(BigInt(data.market_liquidity), pair.loan.decimals);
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
    if (pair.productBook) return [{ pair, market: undefined }];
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

export async function listCatalogPairs(
  chainId: number,
  signal: AbortSignal,
  pair: Pick<BlueMarket, "loanToken" | "collateralToken">,
) {
  const markets = await readMorphoPages<CatalogMarket>(
    "/midnight/markets",
    new URLSearchParams({
      chain_ids: String(chainId),
      loan_assets: pair.loanToken,
      collateral_assets: pair.collateralToken,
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
