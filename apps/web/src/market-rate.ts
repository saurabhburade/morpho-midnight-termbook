import { executionApy } from "../../../packages/sdk/src/yield.ts";
import { type Deployment, request } from "./market";
import { readMorphoPages } from "./morpho-api";

export type RateMarket = {
  market_id: string;
  maturity: number;
  total_units?: string;
};
type Trade = {
  event_type: string;
  created_at: number;
  maturity: number;
  data: { assets: string; units: string };
};
type RateTotal = {
  sum: number;
  count: number;
  last?: { value: number; timestamp: number };
};
type FillRange = { open: number; high: number; low: number; close: number };
export type MarketRateBar = {
  timestamp: number;
  lend: number | null;
  borrow: number | null;
  ohlc: FillRange;
  lastFillAt?: { lend: number | null; borrow: number | null };
};
export type MarketRateHistory = {
  start: number;
  end: number;
  mean: number | null;
  lendCount: number;
  borrowCount: number;
  bars: MarketRateBar[];
};

const mean = ({ sum, count }: RateTotal) => (count ? sum / count : null);

export function rateMarketParams(deployment: Deployment) {
  return {
    chain_ids: String(deployment.canonicalChainId),
    loan_assets: deployment.loanToken,
    collateral_assets: deployment.wrappedCollateral,
    active_only: "true",
    listed: "true",
    limit: "100",
  };
}

export function listRateMarkets(
  filters: ReturnType<typeof rateMarketParams>,
  signal: AbortSignal,
) {
  return readMorphoPages<RateMarket>(
    "/midnight/markets",
    new URLSearchParams(filters),
    signal,
  );
}

export function closestRateMarket<T extends RateMarket>(
  markets: T[],
  tenor: number,
  now: number,
  tenors: number[] = [tenor],
) {
  const target = now + tenor;
  let closest: T | undefined;
  let funded: T | undefined;
  for (const market of markets) {
    if (market.maturity <= now) continue;
    const distance = Math.abs(market.maturity - target);
    if (!closest || distance < Math.abs(closest.maturity - target)) {
      closest = market;
    }
    // Compare with the other offered tenors before substituting a funded maturity.
    if (
      Number(market.total_units) > 0 &&
      tenors.every(
        (other) => distance <= Math.abs(market.maturity - now - other),
      ) &&
      (!funded || distance < Math.abs(funded.maturity - target))
    ) {
      funded = market;
    }
  }
  return funded ?? closest;
}

export async function readMarketRate(
  market: RateMarket,
  now: number,
  {
    interval,
    window,
    lastExecuted,
  }: { interval: number; window: number; lastExecuted?: boolean },
  signal: AbortSignal,
): Promise<MarketRateHistory> {
  const start = now - window;
  const params = new URLSearchParams({
    created_at_gte: String(start),
    created_at_lte: String(now),
    event_types: "lend,borrow",
    sort_direction: "asc",
    limit: "1000",
  });
  const trades = await readMorphoPages<Omit<Trade, "maturity">>(
    `/midnight/markets/${market.market_id}/transactions`,
    params,
    signal,
  );
  return rateHistory(
    trades.map((trade) => ({ ...trade, maturity: market.maturity })),
    now,
    { interval, window, lastExecuted },
  );
}

export type ProductRateHistory = {
  source: "rpc" | "envio";
  end: string;
  fills: {
    buy: boolean;
    executionTimestamp: string;
    maturity: string;
    units: string;
    buyerAssets: string;
    sellerAssets: string;
  }[];
};

export async function readProductRate(
  deployment: Deployment,
  tenor: number,
  settings: { interval: number; window: number },
  signal: AbortSignal,
) {
  const params = new URLSearchParams({
    deployment: deployment.id,
    tenor: String(tenor),
    window: String(settings.window),
  });
  const result = await request<ProductRateHistory>(`/history?${params}`, {
    signal,
  });
  const trades: Trade[] = result.fills.map((fill) => ({
    event_type: fill.buy ? "lend" : "borrow",
    created_at: Number(fill.executionTimestamp),
    maturity: Number(fill.maturity),
    data: {
      units: fill.units,
      assets: fill.buy ? fill.buyerAssets : fill.sellerAssets,
    },
  }));
  return {
    ...rateHistory(trades, Number(result.end), {
      ...settings,
      lastExecuted: true,
    }),
    source: result.source,
  };
}

function rateHistory(
  trades: Trade[],
  now: number,
  {
    interval,
    window,
    lastExecuted = false,
  }: { interval: number; window: number; lastExecuted?: boolean },
): MarketRateHistory {
  const start = now - window;
  const bucket = (time: number) => Math.floor(time / interval) * interval;
  let sum = 0;
  let lendCount = 0;
  let borrowCount = 0;
  const buckets = new Map<
    number,
    { lend: RateTotal; borrow: RateTotal; ohlc: FillRange }
  >();
  for (const trade of trades) {
    if (trade.event_type !== "lend" && trade.event_type !== "borrow") continue;
    if (trade.created_at < start || trade.created_at > now) continue;
    const apy = executionApy(
      BigInt(trade.data.units),
      BigInt(trade.data.assets),
      trade.maturity - trade.created_at,
    );
    if (apy === null) continue;
    const timestamp = bucket(trade.created_at);
    let totals = buckets.get(timestamp);
    if (!totals) {
      totals = {
        lend: { sum: 0, count: 0 },
        borrow: { sum: 0, count: 0 },
        ohlc: { open: apy, high: apy, low: apy, close: apy },
      };
      buckets.set(timestamp, totals);
    }
    totals.ohlc.high = Math.max(totals.ohlc.high, apy);
    totals.ohlc.low = Math.min(totals.ohlc.low, apy);
    totals.ohlc.close = apy;
    totals[trade.event_type].sum += apy;
    totals[trade.event_type].count++;
    totals[trade.event_type].last = { value: apy, timestamp: trade.created_at };
    sum += apy;
    if (trade.event_type === "lend") lendCount++;
    else borrowCount++;
  }

  const count = lendCount + borrowCount;
  const bars = Array.from(buckets, ([timestamp, totals]) => ({
    timestamp,
    lend: lastExecuted ? (totals.lend.last?.value ?? null) : mean(totals.lend),
    borrow: lastExecuted
      ? (totals.borrow.last?.value ?? null)
      : mean(totals.borrow),
    ohlc: totals.ohlc,
    ...(lastExecuted
      ? {
          lastFillAt: {
            lend: totals.lend.last?.timestamp ?? null,
            borrow: totals.borrow.last?.timestamp ?? null,
          },
        }
      : {}),
  })).sort((a, b) => a.timestamp - b.timestamp);
  return {
    start: bucket(start),
    end: bucket(now),
    mean: count ? sum / count : null,
    lendCount,
    borrowCount,
    bars,
  };
}
