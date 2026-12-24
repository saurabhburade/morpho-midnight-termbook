import {
  rateHistory,
  type MarketRateHistory,
  type Trade,
} from "../../../packages/sdk/src/rate-history.ts";
export type {
  MarketRateBar,
  MarketRateHistory,
} from "../../../packages/sdk/src/rate-history.ts";
import { type Deployment, request } from "./market";
import { readMorphoPages } from "./morpho-api";

export type RateMarket = {
  market_id: string;
  maturity: number;
  total_units?: string;
};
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

export async function readProductRate(
  deployment: Deployment,
  tenor: number,
  settings: { interval: number; window: number },
  signal: AbortSignal,
) {
  const params = new URLSearchParams({
    deployment: deployment.id,
    tenor: String(tenor),
    interval: String(settings.interval),
    window: String(settings.window),
  });
  return request<MarketRateHistory & { source: "rpc" | "envio" }>(
    `/history?${params}`,
    { signal },
  );
}
