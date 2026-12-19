import { formatUnits } from "viem";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import { executionApy } from "../../../packages/sdk/src/yield.ts";
import { ceilDiv } from "../../../packages/sdk/src/math.ts";
import { DAY, type Side } from "./market";
import type { MarketBookLevel } from "./market-catalog";
import { readMorpho } from "./morpho-api";

export function fixedApr(price: bigint, seconds: number) {
  if (price <= 0n || seconds <= 0) return null;
  return (((Number(WAD - price) / Number(price)) * 365 * DAY) / seconds) * 100;
}
export function rateLabel(rate: number | null) {
  return rate === null || !Number.isFinite(rate) ? "—" : `${rate.toFixed(2)}%`;
}
export function depthRows(levels: MarketBookLevel[], seconds: number) {
  let total = 0n;
  return levels.map((level) => {
    const price = BigInt(level.price);
    const assets = BigInt(level.assets);
    total += assets;
    return {
      ...level,
      assets,
      total,
      apy: executionApy(WAD, price, seconds),
      apr: fixedApr(price, seconds),
    };
  });
}
export function maturityUnits(assets: bigint, price: bigint, side: Side) {
  if (price <= 0n) return 0n;
  return side === "borrow"
    ? ceilDiv(assets * WAD, price)
    : (assets * WAD) / price;
}
export async function previewPrice(
  id: string,
  side: Side,
  assets: bigint,
  signal: AbortSignal,
) {
  const { data } = await readMorpho<{ data: { average_worst_price: string } }>(
    `/midnight/books/${id}/${side === "borrow" ? "bids" : "asks"}/quote`,
    new URLSearchParams({ assets: assets.toString() }),
    signal,
  );
  return BigInt(data.average_worst_price);
}
export function assetLabel(raw: string | bigint, decimals: number) {
  return formatUnits(BigInt(raw), decimals);
}

// Project the dated book's simple APR onto a rolling tenor. Never present
// the reference market's face value as a fill for a different duration.
export function rollingUnits(
  assets: bigint,
  price: bigint,
  seconds: number,
  tenor: number,
  side: Side,
) {
  if (price <= 0n || seconds <= 0 || tenor <= 0) return 0n;
  if (seconds === tenor) return maturityUnits(assets, price, side);
  const denominator = price * BigInt(seconds);
  const numerator = assets * (denominator + (WAD - price) * BigInt(tenor));
  return side === "borrow"
    ? ceilDiv(numerator, denominator)
    : numerator / denominator;
}
