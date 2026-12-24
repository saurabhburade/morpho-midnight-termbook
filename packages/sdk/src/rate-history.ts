import { executionApr } from "./yield.ts";
export type Trade = {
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
  samples?: RateSample[];
};

const mean = ({ sum, count }: RateTotal) => (count ? sum / count : null);

export function rateHistory(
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
    const apr = executionApr(
      BigInt(trade.data.units),
      BigInt(trade.data.assets),
      trade.maturity - trade.created_at,
    );
    if (apr === null) continue;
    const timestamp = bucket(trade.created_at);
    let totals = buckets.get(timestamp);
    if (!totals) {
      totals = {
        lend: { sum: 0, count: 0 },
        borrow: { sum: 0, count: 0 },
        ohlc: { open: apr, high: apr, low: apr, close: apr },
      };
      buckets.set(timestamp, totals);
    }
    totals.ohlc.high = Math.max(totals.ohlc.high, apr);
    totals.ohlc.low = Math.min(totals.ohlc.low, apr);
    totals.ohlc.close = apr;
    totals[trade.event_type].sum += apr;
    totals[trade.event_type].count++;
    totals[trade.event_type].last = { value: apr, timestamp: trade.created_at };
    sum += apr;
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

export type RateSample = {
  timestamp: number;
  lend: number | null;
  borrow: number | null;
  lastFillAt: { lend: number | null; borrow: number | null };
};

export function marketRateSamples(
  history: MarketRateHistory | undefined,
  interval: number,
  holdLastRate: boolean,
): RateSample[] {
  if (!history) return [];
  const bars = new Map(history.bars.map((bar) => [bar.timestamp, bar]));
  const last = { lend: 0, borrow: 0 };
  const lastFillAt: RateSample["lastFillAt"] = { lend: null, borrow: null };
  return Array.from(
    { length: (history.end - history.start) / interval + 1 },
    (_, index) => {
      const timestamp = history.start + index * interval;
      const bar = bars.get(timestamp);
      for (const side of ["lend", "borrow"] as const) {
        const value = bar?.[side];
        if (value !== undefined && value !== null) {
          last[side] = value;
          lastFillAt[side] = bar?.lastFillAt?.[side] ?? timestamp;
        }
      }
      return {
        timestamp,
        lend: holdLastRate ? last.lend : (bar?.lend ?? null),
        borrow: holdLastRate ? last.borrow : (bar?.borrow ?? null),
        lastFillAt: { ...lastFillAt },
      };
    },
  );
}
