import type { Deployment } from "./market";
import type { UsdPrice } from "./portfolio";
export const PRICE_CACHE_MS = 60_000;
export const PRICE_MAX_AGE_SECONDS = 15 * 60;
export type PositionAsset = {
  selector: string;
  address: string;
  decimals: number;
};
export function positionAssets(
  rows: { profile: Deployment }[],
  blueProfiles: Pick<
    Deployment,
    "canonicalChainId" | "loanToken" | "loanDecimals"
  >[] = [],
) {
  const assets = new Map<string, PositionAsset>();
  const add = (chainId: number, token: string, decimals: number) => {
    const address = token.toLowerCase();
    const selector = `${chainId}:${address}`;
    assets.set(selector, { selector, address, decimals });
  };
  for (const { profile } of rows) {
    add(profile.canonicalChainId, profile.loanToken, profile.loanDecimals);
    add(
      profile.canonicalChainId,
      profile.wrappedCollateral,
      profile.collateralDecimals,
    );
  }
  for (const profile of blueProfiles)
    add(profile.canonicalChainId, profile.loanToken, profile.loanDecimals);
  return [...assets.values()].sort((a, b) =>
    a.selector.localeCompare(b.selector),
  );
}
const cache = new Map<string, { until: number; value: UsdPrice | undefined }>();
export async function readPositionPrices(
  assets: PositionAsset[],
  signal: AbortSignal,
  now = Date.now(),
) {
  const result = new Map<string, UsdPrice>();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, assets.length) }, async () => {
      for (;;) {
        const asset = assets[next++];
        if (!asset) return;
        const existing = cache.get(asset.selector);
        let value =
          existing && existing.until > now ? existing.value : undefined;
        if (!existing || existing.until <= now) {
          try {
            const root = `https://api.morpho.org/v0/tokens/${asset.selector}`;
            const priceResponse = await fetch(`${root}/price`, { signal });
            if (!priceResponse.ok) throw new Error("Price unavailable");
            const { data: price } = (await priceResponse.json()) as {
              data: {
                price: number;
                timestamp: string;
                chain_id: number;
                address: string;
              };
            };
            const metadataResponse = await fetch(root, { signal });
            if (!metadataResponse.ok)
              throw new Error("Token metadata unavailable");
            const { data: metadata } = (await metadataResponse.json()) as {
              data: { decimals: number };
            };
            const timestamp = Number(price.timestamp);
            if (
              !Number.isFinite(price.price) ||
              price.price <= 0 ||
              !Number.isSafeInteger(timestamp) ||
              timestamp > now / 1000 + 60 ||
              now / 1000 - timestamp > PRICE_MAX_AGE_SECONDS ||
              metadata.decimals !== asset.decimals ||
              `${price.chain_id}:${price.address.toLowerCase()}` !==
                asset.selector
            )
              throw new Error("Price is stale or inconsistent");
            value = {
              usd: price.price,
              decimals: metadata.decimals,
              expiresAt: (timestamp + PRICE_MAX_AGE_SECONDS) * 1000,
            };
            cache.set(asset.selector, {
              until: Math.min(
                now + PRICE_CACHE_MS,
                (timestamp + PRICE_MAX_AGE_SECONDS) * 1000,
              ),
              value,
            });
          } catch {
            if (signal.aborted) throw signal.reason;
            cache.set(asset.selector, {
              until: now + PRICE_CACHE_MS,
              value: undefined,
            });
          }
        }
        if (value) result.set(asset.address, value);
      }
    }),
  );
  return result;
}
