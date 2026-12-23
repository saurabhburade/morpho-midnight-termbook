import { afterEach, expect, it, vi } from "vitest";
import { blueCatalog, marketRoute, navigateMarket } from "./market-route";
import {
  listBlueMarkets,
  listCatalogPairs,
  pickerMarkets,
} from "./market-catalog";

afterEach(() => vi.unstubAllGlobals());

it("groups listed maturities by their directional token pair across pages", async () => {
  const market = (
    market_id: string,
    maturity: number,
    loan_token: string,
    ...collateral: string[]
  ) => ({
    listed: true,
    market_id,
    maturity,
    loan_token,
    collaterals: collateral.map((token) => ({
      token,
      lltv: "860000000000000000",
    })),
  });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        data: [market("reference", 1_800_000_000, "0xAA", "0xBB", "0xCC")],
        cursor: "next page",
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        data: [
          {
            ...market("unlisted", 1_900_000_000, "0xaa", "0xdd"),
            listed: false,
          },
          market("another maturity", 1_900_000_000, "0xaa", "0xbb"),
          market("reverse pair", 1_800_000_000, "0xBB", "0xAA"),
        ],
        cursor: null,
      }),
    );
  vi.stubGlobal("fetch", fetch);

  const pairs = await listCatalogPairs(1, new AbortController().signal);

  expect(pairs.map(({ id, market }) => [id, market.market_id])).toEqual([
    ["0xaa:0xbb", "reference"],
    ["0xaa:0xcc", "reference"],
    ["0xbb:0xaa", "reverse pair"],
  ]);
  expect(pairs[0].terms.map((term) => term.market_id)).toEqual([
    "reference",
    "another maturity",
  ]);
  expect(pairs[1].terms).toHaveLength(1);
  const first = new URL(fetch.mock.calls[0][0]);
  const second = new URL(fetch.mock.calls[1][0]);
  expect(first.pathname).toBe("/v0/midnight/markets");
  expect(first.searchParams.get("chain_ids")).toBe("1");
  expect(first.searchParams.get("listed")).toBe("true");
  expect(first.searchParams.get("active_only")).toBe("true");
  expect(first.searchParams.get("sort_by")).toBe("total_units");
  expect(first.searchParams.get("sort_direction")).toBe("desc");
  expect(second.searchParams.get("cursor")).toBe("next page");
});

it("ranks listed Blue markets across pages by USD TVL, keeping duplicate pairs and missing values last", async () => {
  const row = (
    marketId: string,
    liquidityAssetsUsd: number | null,
    collateralAssetsUsd: number,
    listed = true,
  ) => ({
    marketId,
    listed,
    loanAsset: { address: "0xAA" },
    collateralAsset: { address: "0xBB" },
    lltv: "865000000000000000",
    state: { liquidityAssetsUsd, collateralAssetsUsd },
  });
  const page = (...items: ReturnType<typeof row>[]) =>
    Response.json({
      data: { markets: { items, pageInfo: { countTotal: 5 } } },
    });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      page(row("a", null, 100), row("b", 1000, 1000, false), row("c", 50, 10)),
    )
    .mockResolvedValueOnce(page(row("d", 10, 80), row("e", 0, 0)));
  vi.stubGlobal("fetch", fetch);
  const markets = await listBlueMarkets(8453, new AbortController().signal);
  expect(fetch.mock.calls[0][0]).toBe("/api/morpho/graphql");
  const first = JSON.parse(fetch.mock.calls[0][1].body);
  expect(first.query).toContain("listed: true");
  expect(first.variables).toEqual({ chain: 8453, skip: 0 });
  expect(JSON.parse(fetch.mock.calls[1][1].body).variables.skip).toBe(3);
  expect(markets.map((m) => [m.id, m.tvlUsd])).toEqual([
    ["d", 90],
    ["c", 60],
    ["e", 0],
    ["a", null],
  ]);
  const midnight = new Map([
    ["0xaa:0xbb", { market_id: "reference", maturity: 1_900_000_000 }],
  ]);
  const reverse = {
    ...markets[0],
    id: "reverse",
    loanToken: "0xbb",
    collateralToken: "0xaa",
  };
  expect(
    pickerMarkets([reverse, ...markets], midnight, true).map(
      ({ pair }) => pair.id,
    ),
  ).toEqual(["d", "c", "e", "a"]);
  expect(pickerMarkets(markets, undefined, true)).toEqual([]);
  expect(
    pickerMarkets([reverse, ...markets], midnight, false).map(
      ({ pair }) => pair.id,
    ),
  ).toEqual(["reverse", "d", "c", "e", "a"]);
  expect(pickerMarkets(markets, undefined, false)).toHaveLength(4);
  expect(markets[0]).toMatchObject({
    chainId: 8453,
    loanToken: "0xaa",
    collateralToken: "0xbb",
    lltv: "86.5%",
  });
});

it("normalizes Blue URLs and distinguishes invalid links from the home page", () => {
  const id = `0x${"Ab".repeat(32)}`;
  expect(marketRoute(`/${id}/`)).toBe(id.toLowerCase());
  expect(marketRoute(`/market/${id}/`)).toBe(id.toLowerCase());
  expect(marketRoute("/123")).toBeNull();
  expect(marketRoute(`/${id}/other`)).toBeNull();
  expect(marketRoute("/market/123")).toBeNull();
  expect(marketRoute(`/market/${id}/other`)).toBeNull();
  expect(marketRoute("/")).toBeUndefined();
});

it("opens picker selections at their market ID route and notifies subscribers", () => {
  const id = `0x${"Ab".repeat(32)}`;
  const location = { pathname: "/" };
  const listener = vi.fn();
  const window = new EventTarget();
  window.addEventListener("marketchange", () => {
    listener(marketRoute(location.pathname));
  });
  const pushState = vi.fn((_state, _title, path: string) => {
    location.pathname = path;
  });
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", { pushState });
  vi.stubGlobal("window", window);

  navigateMarket(id);
  expect(location.pathname).toBe(`/${id.toLowerCase()}`);
  expect(listener).toHaveBeenLastCalledWith(id.toLowerCase());
  navigateMarket(id);
  expect(pushState).toHaveBeenCalledTimes(1);
  navigateMarket();
  expect(location.pathname).toBe("/");
  expect(listener).toHaveBeenLastCalledWith(undefined);
});

it("shares Blue catalog queries across consumers and revalidates every five minutes", () => {
  expect(blueCatalog(1)).toMatchObject({
    queryKey: ["blue-markets", 1],
    staleTime: 300_000,
    refetchInterval: 300_000,
    gcTime: 3_600_000,
  });
  expect(blueCatalog(8453).queryKey).not.toEqual(blueCatalog(1).queryKey);
});
