import { formatUnits } from "viem";
import { WAD } from "../../../packages/sdk/src/quote.ts";
import { groupDepth } from "./book-depth";
import { DAY } from "./market";
import type { MarketBookLevel } from "./market-catalog";

export function fixedApr(price: bigint, seconds: number) {
  if (price <= 0n || seconds <= 0) return null;
  return (((Number(WAD - price) / Number(price)) * 365 * DAY) / seconds) * 100;
}
export function depthRows(levels: MarketBookLevel[], seconds: number) {
  return groupDepth(
    levels.map(({ price, assets }) => ({
      price,
      size: BigInt(assets),
      apr: fixedApr(BigInt(price), seconds),
    })),
  );
}
export function assetLabel(raw: string | bigint, decimals: number) {
  return formatUnits(BigInt(raw), decimals);
}
