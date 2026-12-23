import { useQueries, useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { listBlueMarkets, listCatalogPairs } from "./market-catalog";
import { MORPHO_GRAPHQL_CACHE_MS } from "../../../packages/sdk/src/morpho-graphql.ts";

export function marketRoute(path: string) {
  if (path === "/" || path === "/portfolio") return undefined;
  return (
    /^\/(?:market\/)?(0x[\da-f]{64})\/?$/i.exec(path)?.[1].toLowerCase() ?? null
  );
}

function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener("marketchange", listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener("marketchange", listener);
  };
}

export function navigateMarket(id?: string) {
  const path = id ? `/${id.toLowerCase()}` : "/";
  if (location.pathname === path) return;
  history.pushState(null, "", path);
  window.dispatchEvent(new Event("marketchange"));
}

export function blueCatalog(chainId: number) {
  return {
    queryKey: ["blue-markets", chainId],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      listBlueMarkets(chainId, signal),
    staleTime: MORPHO_GRAPHQL_CACHE_MS,
    refetchInterval: MORPHO_GRAPHQL_CACHE_MS,
    gcTime: 60 * 60_000,
    retry: 1,
  };
}

export function midnightCatalog(chainId: number) {
  return {
    queryKey: ["midnight-listed-pairs", chainId],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      listCatalogPairs(chainId, signal),
    staleTime: 60_000,
  };
}
export function useMidnightPairs(chainId: number) {
  return useQuery({
    ...midnightCatalog(chainId),
    select: (pairs) => new Map(pairs.map((pair) => [pair.id, pair.market])),
  });
}

export function useMarketRoute() {
  const path = useSyncExternalStore(subscribe, () => location.pathname);
  const id = marketRoute(path);
  const defaultMarket = path === "/";
  const catalogs = useQueries({
    queries: id || defaultMarket ? [1, 8453].map(blueCatalog) : [],
  });
  const market = catalogs
    .flatMap((query) => query.data ?? [])
    .find((row) =>
      defaultMarket
        ? row.collateral.symbol.toLowerCase() === "cbbtc" &&
          row.loan.symbol.toLowerCase() === "usdc"
        : row.id === id,
    );
  if (id === undefined && !defaultMarket) return undefined;
  return {
    id: market?.id ?? id,
    market,
    pending: !market && catalogs.some((query) => query.isPending),
    status: catalogs.some((query) => query.isError)
      ? "Couldn’t load Blue markets."
      : defaultMarket
        ? "cbBTC / USDC market not found on Ethereum or Base."
        : "Market not found on Ethereum or Base.",
  };
}
