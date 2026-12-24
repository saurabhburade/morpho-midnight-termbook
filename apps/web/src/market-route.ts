import type { Deployment } from "./market";
import { skipToken, useQueries, useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import {
  type BlueMarket,
  configuredMarkets,
  pairKey,
  readDisplayPrice,
  listCatalogPairs,
} from "./market-catalog";
import { PRICE_CACHE_MS } from "./portfolio-prices";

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

export function navigateMarket(id?: string, chainId?: number) {
  const path = id ? `/${id.toLowerCase()}` : "/";
  const target =
    path + (chainId ? `?chainId=${chainId}` : (location.search ?? ""));
  if (location.pathname + (location.search ?? "") === target) return;
  history.pushState(null, "", target);
  window.dispatchEvent(new Event("marketchange"));
}

export function midnightCatalog(pair?: BlueMarket) {
  return {
    queryKey: ["midnight-listed-pairs", pair?.chainId, pair && pairKey(pair)],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      pair ? listCatalogPairs(pair.chainId, signal, pair) : Promise.resolve([]),
    staleTime: 60_000,
    retry: false,
  };
}
export function useListedBooks() {
  return (
    useQuery<{ profiles: Deployment[] }>({
      queryKey: ["deployment-registry"],
      queryFn: skipToken,
    }).data?.profiles ?? []
  );
}

export function resolveMarket(path: string, chainId?: number) {
  const rows = configuredMarkets(chainId);
  const id = marketRoute(path);
  if (path === "/") return rows[0];
  return rows.find((row) => row.id === id);
}

export function useMarketRoute(chainId?: number) {
  const path = useSyncExternalStore(subscribe, () => location.pathname);
  const id = marketRoute(path);
  const row = resolveMarket(path, chainId);
  const prices = useQueries({
    queries: row
      ? [row.loanToken, row.collateralToken].map((address) => ({
          queryKey: ["display-price", row.chainId, address],
          queryFn: ({ signal }: { signal: AbortSignal }) =>
            readDisplayPrice(row.chainId, address, signal),
          retry: false,
          staleTime: PRICE_CACHE_MS,
          refetchInterval: PRICE_CACHE_MS,
        }))
      : [],
  });
  if (id === undefined && path !== "/") return undefined;
  const market = row && {
    ...row,
    loan: {
      ...row.loan,
      price: { usd: prices[0]?.isError ? null : (prices[0]?.data ?? null) },
    },
    collateral: {
      ...row.collateral,
      price: { usd: prices[1]?.isError ? null : (prices[1]?.data ?? null) },
    },
  };
  return {
    id: market?.id ?? id,
    market,
    status: "Market not configured on the selected network.",
  };
}
