import chains from "../../../packages/sdk/chains.json" with { type: "json" };
import { liveHoldings } from "./base-adapters";
import { remember, savedTerms } from "./base-adapters";
import { test, expect, vi } from "vitest";
import {
  createWalletClient,
  custom,
  erc20Abi,
  zeroAddress,
  zeroHash,
  type PublicClient,
  type Hex,
} from "viem";
import { base } from "viem/chains";
import {
  canTrade,
  compatiblePosition,
  guardedProvider,
  baseProduct,
} from "./base-trading";
import { markets } from "./config/markets";
import { marketId, networks } from "../../../packages/sdk/src/chain.ts";
import {
  POLICY_HASH,
  BASE_TICK_PRODUCT,
  digestQuote,
  typedQuote,
} from "../../../packages/sdk/src/quote.ts";
import type { Deployment } from "./market";
import type { WalletSession } from "./wallet-config";

const pin = chains.find((chain) => chain.chainId === 8453)?.product;
vi.mock("viem", async (original) => {
  const lib = await original<typeof import("viem")>();
  return {
    ...lib,
    keccak256: (input: Hex) =>
      input === "0x1234" ? pin?.runtimeHash : lib.keccak256(input),
  };
});
const pair = markets[0];
const d: Deployment = {
  chainId: 8453,
  canonicalChainId: 8453,
  network: "base",
  id: "base-" + pair.id,
  product: baseProduct,
  supportsExactApr: baseProduct !== BASE_TICK_PRODUCT,
  core: networks.base.core as Hex,
  policyHash: POLICY_HASH,
  tradingMarketId: pair.id,
  blueMarketId: pair.id,
  tenors: [2592000, 7776000, 15552000],
  loanSymbol: pair.loan.symbol,
  loanDecimals: pair.loan.decimals,
  loanToken: pair.loan.address,
  wrappedCollateral: pair.collateral.address,
  collateralSymbol: pair.collateral.symbol,
  collateralDecimals: pair.collateral.decimals,
  wrappedCollateralIndex: 0,
  lltv: pair.lltvWad,
  oracle: pair.oracle,
};
test("verified Base profiles trade in the standard build and retain position validation", () => {
  expect(canTrade(d)).toBe(true);
  for (const changes of [
    { chainId: 1 },
    { supportsExactApr: !d.supportsExactApr },
    { tradingMarketId: markets[1].id },
    { loanDecimals: 18 },
    { policyHash: zeroHash },
    { product: zeroAddress },
    { tenors: [2592000] },
  ])
    expect(canTrade({ ...d, ...changes })).toBe(false);
  const id = marketId({
    midnight: d.core,
    chainId: 8453n,
    loanToken: d.loanToken,
    collateralParams: [
      {
        token: d.wrappedCollateral,
        oracle: pair.oracle,
        lltv: BigInt(pair.lltvWad),
        liquidationCursor: 300000000000000000n,
      },
    ],
    maturity: 123n,
    rcfThreshold: 0n,
    enterGate: zeroAddress,
    liquidatorGate: zeroAddress,
  });
  expect(compatiblePosition(d, id, 123)).toBe(true);
  const row = {
    id,
    loanToken: d.loanToken,
    openedAt: 1,
    maturity: 123,
    credit: "0",
    debt: "1000001",
    principal: "990000",
    collateral: [{ token: d.wrappedCollateral, assets: "1000000000000000001" }],
  };
  const data = {
    chainId: 8453,
    scope: "wallet" as const,
    positions: [
      row,
      { ...row, id: zeroHash },
      { ...row, loanToken: zeroAddress },
      { ...row, collateral: [{ token: zeroAddress, assets: "100" }] },
    ],
  };
  expect(liveHoldings(d, data)).toEqual([
    {
      id,
      openedAt: 1,
      maturity: 123,
      side: "borrow",
      credit: 0n,
      debt: 1000001n,
      principal: 990000n,
      collateral: 1000000000000000001n,
      redeemable: 0n,
    },
  ]);
  expect(compatiblePosition(d, id, 124)).toBe(false);
  expect(compatiblePosition(d, zeroHash, 123)).toBe(false);
});
function fake() {
  const state = {
    account: pair.irm,
    chain: "0x2105",
    code: "0x1234",
    forwarded: [] as string[],
  };
  const session: WalletSession = {
    account: state.account,
    provider: {
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return [state.account];
        if (method === "eth_chainId") return state.chain;
        state.forwarded.push(method);
        return zeroHash;
      }) as WalletSession["provider"]["request"],
    },
  };
  const call = vi.fn(async () => ({ data: "0x01" }));
  const reader = {
    getCode: async () => state.code,
    getBlock: async () => ({
      number: BigInt(pin?.fromBlock ?? 0) + 1n,
      timestamp: BigInt(Math.floor(Date.now() / 1000)),
    }),
    call,
  } as unknown as PublicClient;
  const q = {
    maker: session.account,
    buy: true,
    tradingMarketId: pair.id,
    policyHash: POLICY_HASH,
    salt: zeroHash,
    allowedTaker: zeroAddress,
    lockCollateral: false,
    revolving: false,
    maxCollateral: 0n,
    collateralPerUnitWad: 0n,
    blueMarketId: zeroHash,
    start: 1n,
    expiry: 100n,
    tenor: 2592000,
    tick: 2,
    continuousFeeCap: 0,
    maxAssets: 1n,
  };
  const guarded = guardedProvider(session, reader, [d.loanToken], () =>
    digestQuote(8453, d.product, q),
  );
  const wallet = createWalletClient({
    account: session.account,
    chain: base,
    transport: custom(guarded, { retryCount: 0 }),
  });
  const approve = () =>
    wallet.writeContract({
      address: d.loanToken,
      abi: erc20Abi,
      functionName: "approve",
      args: [d.core, 100n],
    });
  return { state, approve, call, wallet, q, guarded };
}
test("viem forwards one simulated approval and only the exact v4 quote to a stub", async () => {
  const { state, approve, call, wallet, q } = fake();
  await approve();
  expect(call).toHaveBeenCalledTimes(1);
  await wallet.signTypedData(typedQuote(8453, d.product, q));
  await expect(
    wallet.signTypedData(typedQuote(1, d.product, q)),
  ).rejects.toThrow();
  expect(state.forwarded).toEqual([
    "eth_sendTransaction",
    "eth_signTypedData_v4",
  ]);
});
test("reject code drift, failed simulation, changed wallet, chain or destination before forwarding", async () => {
  const { state, approve, call, guarded } = fake();
  state.code = "0x12";
  await expect(approve()).rejects.toThrow();
  state.code = "0x1234";
  call.mockResolvedValueOnce({ data: "0x00" });
  await expect(approve()).rejects.toThrow();
  call.mockRejectedValueOnce(new Error("revert"));
  await expect(approve()).rejects.toThrow();
  await expect(
    guarded.request({
      method: "eth_sendTransaction",
      params: [{ from: state.account, to: zeroAddress, data: "0x12" }],
    }),
  ).rejects.toThrow();
  state.chain = "0x1";
  await expect(approve()).rejects.toThrow();
  state.chain = "0x2105";
  call.mockImplementationOnce(async () => {
    state.account = zeroAddress;
    return { data: "0x01" };
  });
  await expect(approve()).rejects.toThrow();
  expect(state.forwarded).toEqual([]);
});

test("recover callback salts and unsigned terms only for the right account and trading market", () => {
  const { q } = fake();
  const store: Record<string, string> = {};
  vi.stubGlobal(
    "localStorage",
    Object.assign(store, {
      setItem: (k: string, v: string) => {
        store[k] = v;
      },
      getItem: (k: string) => store[k],
    }),
  );
  try {
    remember(d, q.maker, q.salt);
    remember(d, q.maker, q);
    expect(savedTerms(d, q.maker).quotes).toEqual([q]);
    expect(savedTerms(d, q.maker).salts.has(q.salt)).toBe(true);
    expect(savedTerms(d, zeroAddress).quotes).toEqual([]);
    expect(
      savedTerms({ ...d, tradingMarketId: markets[1].id }, q.maker).salts.size,
    ).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Base APR signatures bind untagged basis points to the new product and chain", () => {
  const { q } = fake();
  const product = pair.irm;
  const tagged = { ...q, tick: 0x8000 + 800 };
  for (const chainId of [8453, 31338]) {
    const signed = typedQuote(chainId, product, tagged);
    expect(signed.message).toMatchObject({ aprBps: 800 });
    expect(signed.message).not.toHaveProperty("tick");
    expect(signed.types.Quote[6]).toEqual({ name: "aprBps", type: "uint16" });
  }
  expect(typedQuote(8453, baseProduct, q).message).toEqual(q);
  expect(typedQuote(8453, product, q).message).toEqual(q);
  expect(digestQuote(8453, product, tagged)).not.toBe(
    digestQuote(31338, product, tagged),
  );
  expect(digestQuote(8453, product, tagged)).not.toBe(
    digestQuote(8453, pair.oracle, tagged),
  );
});
