import type { Positions } from "./base-adapters";
export { liveHoldings } from "./base-adapters";
import type { Address } from "viem";
import { useQuery } from "@tanstack/react-query";
import { request } from "./market";

export function useLivePositions(
  chainId: number,
  account: Address | null,
  refresh: number,
) {
  return useQuery({
    queryKey: ["live-positions", chainId, account, refresh],
    enabled: !!account && (chainId === 8453 || chainId === 1),
    queryFn: async ({ signal }) => {
      const response = await request<Positions>(
        `/positions?chainId=${chainId}&wallet=${account}`,
        { signal },
      );
      if (response.chainId !== chainId)
        throw new Error("Position chain mismatch");
      return response;
    },
    placeholderData: (previous, query) =>
      query?.queryKey[1] === chainId && query.queryKey[2] === account
        ? previous
        : undefined,
    refetchInterval: 30000,
    retry: false,
  });
}
