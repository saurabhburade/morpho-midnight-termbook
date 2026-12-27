import { encodeAbiParameters, keccak256, parseAbiParameters } from "viem";
import { markets } from "./config/markets";
import type { Deployment } from "./market";
import { afterEach, expect, it, vi } from "vitest";
import { resolveMarket, marketRoute, navigateMarket } from "./market-route";
import {
  withProductBooks,
  configuredMarkets,
  configuredToken,
  compatibleBook,
  readDisplayPrice,
  listCatalogPairs,
  marketPriceLabel,
  pickerMarkets,
} from "./market-catalog";

afterEach(() => vi.unstubAllGlobals());

it("shows missing and zero market prices as 0.00 while preserving small prices", () => {
  expect(marketPriceLabel(undefined)).toBe("0.00");
  expect(marketPriceLabel(null)).toBe("0.00");
  expect(marketPriceLabel(0n)).toBe("0.00");
  expect(marketPriceLabel(1n)).toBe("1.000e-18");
});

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

  const pairs = await listCatalogPairs(1, new AbortController().signal, {
    loanToken: "0xaa",
    collateralToken: "0xbb",
  });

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
  expect(first.searchParams.get("loan_assets")).toBe("0xaa");
  expect(first.searchParams.get("collateral_assets")).toBe("0xbb");
  expect(first.pathname).toBe("/v0/midnight/markets");
  expect(first.searchParams.get("chain_ids")).toBe("1");
  expect(first.searchParams.get("listed")).toBe("true");
  expect(first.searchParams.get("active_only")).toBe("true");
  expect(first.searchParams.get("sort_by")).toBe("total_units");
  expect(first.searchParams.get("sort_direction")).toBe("desc");
  expect(second.searchParams.get("cursor")).toBe("next page");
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
  expect(marketRoute("/about")).toBeUndefined();
  expect(resolveMarket("/about")).toBeUndefined();
});

it("opens picker selections at their normalized market ID without duplicate history entries", () => {
  const id = `0x${"Ab".repeat(32)}`;
  const location = { pathname: "/" };
  const pushState = vi.fn((_state, _title, path: string) => {
    location.pathname = path;
  });
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", { pushState });

  navigateMarket(id);
  expect(location.pathname).toBe(`/${id.toLowerCase()}`);
  navigateMarket(id);
  expect(pushState).toHaveBeenCalledTimes(1);
  navigateMarket();
  expect(location.pathname).toBe("/");
});

it("keeps identical Blue IDs on distinct network routes and preserves the selected chain on return", () => {
  const id = "0x" + "1".repeat(64);
  const location = { pathname: "/", search: "" };
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", {
    pushState: (_state: unknown, _title: string, path: string) => {
      const url = new URL(path, "https://app.example");
      location.pathname = url.pathname;
      location.search = url.search;
    },
  });
  navigateMarket(id, 1);
  expect(location).toEqual({ pathname: "/" + id, search: "?chainId=1" });
  navigateMarket(id, 8453);
  expect(location).toEqual({ pathname: "/" + id, search: "?chainId=8453" });
  navigateMarket();
  expect(location).toEqual({ pathname: "/", search: "?chainId=8453" });
});

it("uses only local configuration for home, deep links, icons and picker order", () => {
  const fetch = vi.fn(() => {
    throw Error("offline");
  });
  vi.stubGlobal("fetch", fetch);
  for (const chainId of [1, 8453]) {
    const rows = configuredMarkets(chainId);
    expect(rows.map((m) => m.id)).toEqual(
      markets
        .filter((m) => m.chainId === chainId)
        .map((m) => m.id.toLowerCase()),
    );
    expect(resolveMarket("/", chainId)).toEqual(rows[0]);
    expect(pickerMarkets(rows).map((r) => r.pair)).toEqual(rows);
    for (const pair of rows) {
      expect(resolveMarket("/market/" + pair.id, chainId)).toEqual(pair);
      for (const asset of [pair.loan, pair.collateral]) {
        expect(
          configuredToken(chainId, asset.address.toLowerCase())?.iconUrl,
        ).toBe(asset.iconUrl);
        expect(asset.iconUrl).toMatch(
          /^https:\/\/(cdn\.morpho\.org|raw\.githubusercontent\.com\/trustwallet\/assets)\//,
        );
      }
    }
  }
  expect(resolveMarket("/0x" + "1".repeat(64), 99)).toBeUndefined();
  expect(resolveMarket("/0x" + "0".repeat(64), 8453)).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it("checks unique chain-scoped IDs and recomputes each Blue ID from its public terms", () => {
  const seen = new Set<string>();
  for (const m of markets) {
    const key = m.chainId + "/" + m.id.toLowerCase();
    expect(seen.has(key)).toBe(false);
    seen.add(key);
    expect(
      keccak256(
        encodeAbiParameters(
          parseAbiParameters("address,address,address,address,uint256"),
          [
            m.loan.address,
            m.collateral.address,
            m.oracle,
            m.irm,
            BigInt(m.lltvWad),
          ],
        ),
      ),
    ).toBe(m.id.toLowerCase());
  }
});

it("only annotates matching configured books and preserves unquoted rows and order", () => {
  const seed = {
    chainId: 8453,
    id: "0x01",
    blue: "0x02",
    oracle: "0x03",
    irm: "0x04",
    lltvWad: "860000000000000000",
    loan: {
      address: "0x11",
      symbol: "A",
      decimals: 6,
      iconUrl: "https://cdn.morpho.org/assets/logos/usdc.svg",
    },
    collateral: {
      address: "0x12",
      symbol: "B",
      decimals: 8,
      iconUrl: "https://cdn.morpho.org/assets/logos/cbbtc.svg",
    },
  } as const;
  const [a, b] = configuredMarkets(8453, [seed, { ...seed, id: "0x05" }]);
  const profile = {
    canonicalChainId: 8453,
    chainId: 8453,
    tradingMarketId: b.id,
    loanToken: b.loanToken,
    wrappedCollateral: b.collateralToken,
    loanDecimals: b.loan.decimals,
    collateralDecimals: b.collateral.decimals,
    lltv: b.lltvWad,
    oracle: b.oracle,
  } as Deployment;
  const extra = {
    ...profile,
    tradingMarketId: ("0x" + "a".repeat(64)) as Deployment["tradingMarketId"],
  };
  const rows = withProductBooks([a, b], [extra, profile]);
  expect(rows.map((m) => [m.id, m.productBook])).toEqual([
    [a.id, undefined],
    [b.id, profile],
  ]);
  expect(withProductBooks([], [profile])).toEqual([]);
  expect(compatibleBook(b, { ...profile, canonicalChainId: 1 })).toBe(false);
  expect(compatibleBook(b, { ...profile, loanDecimals: 4 })).toBe(false);
  expect(compatibleBook(b, { ...profile, lltv: "0" })).toBe(false);
  expect(pickerMarkets(rows)).toEqual(
    rows.map((pair) => ({ pair, market: undefined })),
  );
});

it("reads a single live price and rejects cross-chain results", async () => {
  const address = "0xab";
  const fetch = vi.fn(async () =>
    Response.json({
      data: {
        chain_id: 1,
        address,
        price: 10,
        timestamp: String(Math.floor(Date.now() / 1000)),
      },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  await expect(readDisplayPrice(1, address, signal)).resolves.toBe(10);
  expect(fetch).toHaveBeenCalledWith(
    "https://api.morpho.org/v0/tokens/1:0xab/price",
    { signal },
  );
  await expect(readDisplayPrice(8453, address, signal)).rejects.toThrow(
    "Invalid market price",
  );
});
