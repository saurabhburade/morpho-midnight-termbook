import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { Address, Hex } from "viem";
import { canTrade } from "./base-trading";
import type { Deployment } from "./market";
import type { BlueSource, BlueSupplyDeposit } from "./portfolio-blue";
import { previewBlueSupplyWithdrawal } from "./wallet";

const previewLifetime = 30_000;

export function blueWithdrawalQuery(
  profile: Deployment,
  account: Address,
  market: Hex,
  source: Pick<BlueSource, "factory" | "salt">,
) {
  return queryOptions({
    // The callback and shares are RPC results. The factory, owner and salt
    // identify the deposit before either of those reads has finished.
    queryKey: [
      "blue-withdrawal",
      profile.chainId,
      profile.id,
      profile.product,
      account,
      market,
      source.factory,
      source.salt,
    ],
    queryFn: () =>
      previewBlueSupplyWithdrawal(profile, account, market, source),
    staleTime: previewLifetime,
    refetchInterval: 20_000,
    retry: false,
  });
}

export function prefetchBlueWithdrawals(
  client: QueryClient,
  account: Address,
  sources: BlueSource[],
  profiles: Deployment[],
) {
  for (const source of sources) {
    const profile = profiles.find(
      (p) =>
        p.chainId === source.profile.chainId &&
        p.tradingMarketId.toLowerCase() === source.marketId.toLowerCase() &&
        canTrade(p),
    );
    if (profile) {
      void client.prefetchQuery(
        blueWithdrawalQuery(profile, account, source.marketId, source),
      );
    }
  }
}

export function cachedBlueWithdrawal(
  client: QueryClient,
  options: ReturnType<typeof blueWithdrawalQuery>,
  deposit: BlueSupplyDeposit,
) {
  const state = client.getQueryState(options.queryKey);
  if (
    !state?.data ||
    state.status !== "success" ||
    state.isInvalidated ||
    Date.now() - state.dataUpdatedAt >= previewLifetime ||
    state.data.callback.toLowerCase() !== deposit.callback.toLowerCase() ||
    state.data.shares !== deposit.shares
  )
    return undefined;
  return state.data;
}
