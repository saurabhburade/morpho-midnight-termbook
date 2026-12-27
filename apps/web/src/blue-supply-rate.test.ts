import { afterEach, describe, expect, it, vi } from "vitest";
import { Market, MarketParams } from "@morpho-org/blue-sdk";
import { type PublicClient, zeroAddress } from "viem";
import { readPortfolioBlueSupply } from "./portfolio-blue";
import {
  readApiSupplyRate,
  readBlueSupplyRate,
  readRpcSupplyRate,
} from "./blue-supply-rate";
import type { Deployment } from "./market";

const now = 1798043600000;
const timestamp = BigInt(now / 1000);
const params = new MarketParams({
  loanToken: "0x0000000000000000000000000000000000000001",
  collateralToken: "0x0000000000000000000000000000000000000002",
  oracle: "0x0000000000000000000000000000000000000003",
  irm: "0x0000000000000000000000000000000000000004",
  lltv: 860000000000000000n,
});
const profile: Deployment = {
  id: "test",
  network: "ethereum",
  chainId: 31337,
  canonicalChainId: 1,
  loanToken: params.loanToken,
  wrappedCollateral: params.collateralToken,
} as Deployment;
const root = {
  chain_id: 1,
  market_id: params.id,
  loan_token: params.loanToken,
  collateral_token: params.collateralToken,
  oracle_address: params.oracle,
  irm_address: params.irm,
  lltv_wad: params.lltv.toString(),
};
const state = {
  chain_id: 1,
  market_id: params.id,
  last_indexed_block: "123",
  last_accrual_timestamp: Number(timestamp),
  total_supply_assets: "1000000000",
  total_supply_shares: "1000000000000",
  total_borrow_assets: "900000000",
  total_borrow_shares: "900000000000",
  fee_wad: "100000000000000000",
  rate_at_target_per_second_wad: "1000000000",
};
const market = (lastUpdate = timestamp) =>
  new Market({
    params,
    totalSupplyAssets: 1000000000n,
    totalSupplyShares: 1000000000000n,
    totalBorrowAssets: 900000000n,
    totalBorrowShares: 900000000000n,
    fee: 100000000000000000n,
    lastUpdate,
    rateAtTarget: 1000000000n,
  });
const signal = () => new AbortController().signal;
function api(overrides: Partial<typeof state> = {}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json({
        data: url.endsWith("/state")
          ? { ...state, ...overrides }
          : url.includes("/blocks/")
            ? { chain_id: 1, block_number: "123", timestamp: Number(timestamp) }
            : root,
      }),
    ),
  );
}
function rpc() {
  const initial = market(timestamp - 3600n);
  const readContract = vi.fn(
    async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case "idToMarketParams":
          return {
            loanToken: params.loanToken,
            collateralToken: params.collateralToken,
            oracle: params.oracle,
            irm: params.irm,
            lltv: params.lltv,
          };
        case "market":
          return [
            initial.totalSupplyAssets,
            initial.totalSupplyShares,
            initial.totalBorrowAssets,
            initial.totalBorrowShares,
            initial.lastUpdate,
            initial.fee,
          ];
        case "borrowRateView":
          return initial.getAvgBorrowRate(timestamp);
        case "rateAtTarget":
          return initial.rateAtTarget;
        default:
          throw new Error("Unexpected call");
      }
    },
  );
  const client = {
    getChainId: vi.fn(async () => 31337),
    getBlock: vi.fn(async () => ({ number: 123n, timestamp })),
    readContract,
  };
  return { client: client as unknown as PublicClient, readContract, initial };
}
afterEach(() => vi.unstubAllGlobals());

it("values a shared Portfolio Blue balance once using accrued shares at the rate block", async () => {
  const { client, readContract, initial } = rpc();
  const stateRead = readContract.getMockImplementation();
  const wallet = params.loanToken;
  const callback = params.oracle;
  const shares = 2_000_000n;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        chainId: profile.chainId,
        sources: [
          params.id,
          `0x${"12".repeat(32)}`,
          `0x${"34".repeat(32)}`,
        ].map((salt) => ({
          profile,
          factory: params.irm,
          marketId: params.id,
          salt,
          quotes: [
            {
              id: salt,
              product: params.irm,
              tradingMarketId: params.id,
              collateralSymbol: "WETH",
              tenor: 2592000,
            },
          ],
        })),
      }),
    ),
  );
  const reads = vi.fn(
    async (args: {
      functionName: string;
      args: string[];
      blockNumber: bigint;
    }) => {
      expect(args.blockNumber).toBe(123n);
      if (args.functionName === "callbackOf") {
        expect(args.args[0]).toBe(wallet);
        return args.args[1].endsWith("34") ? zeroAddress : callback;
      }
      if (args.functionName === "position") {
        expect(args.args).toEqual([params.id, callback]);
        return [shares, 0n, 0n];
      }
      return stateRead?.(args);
    },
  );
  Object.assign(client, { readContract: reads });
  const warm = vi.fn(() => expect(client.getBlock).not.toHaveBeenCalled());
  const result = await readPortfolioBlueSupply(
    profile.chainId,
    wallet,
    client,
    signal(),
    warm,
  );
  expect(warm).toHaveBeenCalledOnce();
  expect(result.unavailable).toBe(false);
  expect(result.positions).toMatchObject([
    {
      marketId: params.id,
      assets: initial.accrueInterest(timestamp).toSupplyAssets(shares),
      deposits: [
        {
          callback,
          shares,
          quotes: [{ id: params.id }, { id: `0x${"12".repeat(32)}` }],
        },
      ],
      apr: expect.any(Number),
    },
  ]);
  expect(result.positions[0].apr).toBeGreaterThan(0);
  expect(
    reads.mock.calls.filter(([args]) => args.functionName === "position"),
  ).toHaveLength(1);
});

describe("current Blue supply APR benchmark", () => {
  it("uses fresh current API state with canonical source chain and official SDK APR, not an average", async () => {
    api();
    const fallback = rpc();
    const rate = await readBlueSupplyRate(
      profile,
      params.id,
      signal(),
      fallback.client,
      now,
    );
    expect(rate).toMatchObject({
      source: "api",
      chainId: 1,
      marketId: params.id,
      blockNumber: "123",
      timestamp: Number(timestamp),
    });
    expect(rate.apr).toBeCloseTo(
      Math.log1p(market().getSupplyApy(timestamp)) * 100,
      12,
    );
    expect(fallback.readContract).not.toHaveBeenCalled();
  });
  it("falls back to block-pinned RPC and the real IRM path when the API fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unavailable", { status: 503 })),
    );
    const fallback = rpc();
    const rate = await readBlueSupplyRate(
      profile,
      params.id,
      signal(),
      fallback.client,
      now,
    );
    expect(rate.source).toBe("rpc");
    expect(rate.apr).toBeCloseTo(
      Math.log1p(
        fallback.initial.accrueInterest(timestamp).getSupplyApy(timestamp),
      ) * 100,
      12,
    );
    expect(fallback.readContract.mock.calls.map(([args]) => args)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          functionName: "borrowRateView",
          blockNumber: 123n,
        }),
        expect.objectContaining({
          functionName: "rateAtTarget",
          blockNumber: 123n,
        }),
      ]),
    );
    expect(
      fallback.readContract.mock.calls.every(
        ([args]) => "blockNumber" in args && args.blockNumber === 123n,
      ),
    ).toBe(true);
  });
  it.each([
    { last_accrual_timestamp: Number(timestamp) - 1000 },
    { market_id: "0xwrong" },
    { rate_at_target_per_second_wad: null },
  ])(
    "rejects stale, wrong-market and unsupported API rates: %j",
    async (override) => {
      api(override as Partial<typeof state>);
      const fallback = rpc();
      expect(
        (
          await readBlueSupplyRate(
            profile,
            params.id,
            signal(),
            fallback.client,
            now,
          )
        ).source,
      ).toBe("rpc");
    },
  );
  it("does not turn unavailable sources into a zero rate, and does not fallback after cancellation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    await expect(
      readBlueSupplyRate(profile, params.id, signal(), undefined, now),
    ).rejects.toThrow("offline");
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    const fallback = rpc();
    await expect(
      readBlueSupplyRate(
        profile,
        params.id,
        controller.signal,
        fallback.client,
        now,
      ),
    ).rejects.toThrow("cancelled");
    expect(fallback.readContract).not.toHaveBeenCalled();
  });
  it("rejects RPC chain mismatches and IRMs whose contract rate differs from the supported SDK", async () => {
    const fallback = rpc();
    vi.spyOn(fallback.client, "getChainId").mockResolvedValue(1);
    await expect(
      readRpcSupplyRate(profile, params.id, fallback.client, now),
    ).rejects.toThrow("chain mismatch");
    const inconsistent = rpc();
    const read = inconsistent.readContract.getMockImplementation();
    inconsistent.readContract.mockImplementation(async (args) =>
      args.functionName === "borrowRateView" ? 0n : read?.(args),
    );
    await expect(
      readRpcSupplyRate(profile, params.id, inconsistent.client, now),
    ).rejects.toThrow("inconsistent");
  });
  it("validates selected collateral even when market id and loan token match", async () => {
    api();
    await expect(
      readApiSupplyRate(
        { ...profile, wrappedCollateral: params.loanToken },
        params.id,
        signal(),
        now,
      ),
    ).rejects.toThrow("market mismatch");
  });
});

it("a hung API attempt times out and proceeds to RPC fallback", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            "abort",
            () => reject(options.signal?.reason),
            { once: true },
          );
        }),
    ),
  );
  const fallback = rpc();
  const rate = await readBlueSupplyRate(
    profile,
    params.id,
    signal(),
    fallback.client,
    now,
  );
  expect(rate.source).toBe("rpc");
  expect(fallback.readContract).toHaveBeenCalled();
}, 10_000);

it("caller cancellation interrupts an in-flight API attempt without reading RPC", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            "abort",
            () => reject(options.signal?.reason),
            { once: true },
          );
        }),
    ),
  );
  const controller = new AbortController();
  const fallback = rpc();
  const pending = readBlueSupplyRate(
    profile,
    params.id,
    controller.signal,
    fallback.client,
    now,
  );
  controller.abort(new Error("user cancelled"));
  await expect(pending).rejects.toThrow("user cancelled");
  expect(fallback.readContract).not.toHaveBeenCalled();
});
