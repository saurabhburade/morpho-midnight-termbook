import type { MarketRateHistory } from "./market-rate";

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
