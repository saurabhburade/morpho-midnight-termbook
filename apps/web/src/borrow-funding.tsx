import { useQuery } from "@tanstack/react-query";
import { readWalletFunding } from "./wallet-funding";
import type { Deployment } from "./market";

export function useBorrowFunding(
  deployment: Deployment,
  account: string | null,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["borrow-wallet-funding", deployment.id, account],
    enabled: !!account && enabled,
    queryFn: ({ signal }) => {
      if (!account) throw new Error("Connect a wallet to check collateral.");
      return readWalletFunding(deployment.id, account, false, signal);
    },
    refetchInterval: 5000,
    staleTime: 0,
  });
}
