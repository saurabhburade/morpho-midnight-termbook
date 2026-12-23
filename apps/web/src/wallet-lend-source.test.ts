import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { zeroAddress, type Address, type Hex } from "viem";
import {
  digestQuote,
  json,
  NO_BLUE_MARKET,
  type Quote,
} from "../../../packages/sdk/src/quote.ts";
import type { Deployment } from "./market";
import type { WalletSession } from "./wallet-config";
import type { TransactionState } from "./transaction";
import { fillQuote, publishQuote } from "./wallet";

const state = vi.hoisted(() => ({
  balance: 0n,
  available: "4000",
  callback: "",
  publishFails: false,
  reserved: "0",
  allowance: 100000n,
  roundingLoss: 0n,
  sign: vi.fn(),
  failFill: false,
  writes: [] as string[],
  read: vi.fn(),
  simulate: vi.fn(),
  write: vi.fn(),
  receipt: vi.fn(),
  verified: {} as Record<string, unknown>,
}));
vi.mock("viem", async (original) => ({
  ...(await original<typeof import("viem")>()),
  createPublicClient: () => ({
    getChainId: async () => 31337,
    request: async () => "anvil",
    readContract: state.read,
    simulateContract: state.simulate,
    waitForTransactionReceipt: state.receipt,
    getBlock: async () => ({ timestamp: 100n, number: 10n }),
  }),
  createWalletClient: () => ({
    writeContract: state.write,
    signTypedData: state.sign,
  }),
}));
vi.mock("../../../packages/sdk/src/deployment.ts", () => ({
  readDeployment: async () => state.verified,
}));
vi.mock("../../../packages/sdk/src/blue.ts", async (original) => ({
  ...(await original<typeof import("../../../packages/sdk/src/blue.ts")>()),
  readBlueMarket: async () => ({}),
}));

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const id = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const deployment: Deployment = {
  id: "one",
  network: "ethereum",
  chainId: 31337,
  canonicalChainId: 1,
  core: addr(1),
  product: addr(2),
  template: id(3),
  tenors: [2592000],
  loanToken: addr(4),
  loanSymbol: "USDC",
  loanDecimals: 6,
  collateralSymbol: "WETH",
  collateralDecimals: 18,
  wrappedCollateral: addr(5),
  wrappedCollateralIndex: 0,
};
const account = addr(6);
const source = {
  type: "blue",
  market: id(7),
  salt: id(8),
  callback: addr(9),
} as const;
const quote: Quote = {
  maker: addr(10),
  buy: false,
  tenor: 2592000,
  start: 100n,
  expiry: 200n,
  tick: 4300,
  maxAssets: 10000n,
  continuousFeeCap: 0,
  allowedTaker: zeroAddress,
  templateCommitment: deployment.template,
  salt: id(11),
  wethPerUnitWad: 1n,
  maxWeth: 10000n,
  blueMarketId: NO_BLUE_MARKET,
  revolving: false,
  lockCollateral: false,
};
const digest = digestQuote(deployment.chainId, deployment.product, quote);
const session = {
  account,
  provider: { request: vi.fn() },
} as unknown as WalletSession;

beforeEach(() => {
  vi.clearAllMocks();
  state.balance = 0n;
  state.available = "4000";
  state.failFill = false;
  state.callback = addr(0);
  state.publishFails = false;
  state.reserved = "0";
  state.allowance = 100000n;
  state.roundingLoss = 0n;
  state.sign.mockResolvedValue(`0x${"00".repeat(65)}`);
  state.writes = [];
  state.verified = {
    ...deployment,
    blue: addr(12),
    blueFactory: addr(13),
    wrapped: addr(5),
    wrappedIndex: 0,
    market: { loanToken: deployment.loanToken },
  };
  state.read.mockImplementation(
    async ({ functionName }: { functionName: string }) => {
      if (functionName === "callbackOf") return state.callback;
      if (functionName === "balanceOf") return state.balance;
      if (functionName === "isAuthorized") return true;
      if (functionName === "allowance") return state.allowance;
      throw new Error(`Unexpected read ${functionName}`);
    },
  );
  state.simulate.mockImplementation(
    async (request: { functionName: string }) => {
      if (request.functionName === "fill" && state.failFill)
        throw new Error("Quote no longer fillable");
      return {
        request,
        result:
          request.functionName === "marketTerms"
            ? { tickSpacing: 1, continuousFee: 0 }
            : [2000n, 2000n],
      };
    },
  );
  state.write.mockImplementation(
    async ({
      functionName,
      args,
    }: {
      functionName: string;
      args: unknown[];
    }) => {
      state.writes.push(functionName);
      if (functionName === "createBlueBuyCallback")
        state.callback = source.callback;
      if (functionName === "supply") {
        state.balance -= args[1] as bigint;
        state.available = String(
          BigInt(state.available) + (args[1] as bigint) - state.roundingLoss,
        );
      }
      if (functionName === "withdraw") state.balance += args[1] as bigint;
      return id(state.writes.length);
    },
  );
  state.receipt.mockImplementation(async ({ hash }: { hash: Hex }) => ({
    status: "success",
    transactionHash: hash,
    logs: [],
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/quotes?")) {
        if (state.publishFails) throw new Error("Publication unavailable");
        return new Response(json({ id: digest }));
      }
      if (url.includes("/quotes/"))
        return new Response(
          json({
            id: digest,
            signed: { quote, signature: `0x${"00".repeat(65)}` },
          }),
        );
      if (url.includes("funding=blue"))
        return new Response(
          json({
            snapshot: { blockNumber: "10", timestamp: "100", stale: false },
            withdrawable: String(BigInt(state.available) + 6000n),
            reserved: "6000",
            availableToQuote: state.available,
            positions: [
              {
                salt: source.salt,
                callback: source.callback,
                blueMarketId: source.market,
                withdrawable: "10000",
                reserved: "6000",
                availableToQuote: state.available,
              },
            ],
          }),
        );
      return new Response(
        json({
          snapshot: { blockNumber: "10", timestamp: "100", stale: false },
          token: url.includes("side=bid")
            ? deployment.loanToken
            : state.verified.wrapped,
          spender: url.includes("side=bid")
            ? deployment.core
            : deployment.product,
          reserved: state.reserved,
          balanceReserved: state.reserved,
          balance: String(state.balance),
          allowance: String(state.allowance),
          availableToQuote: String(
            state.balance > BigInt(state.reserved)
              ? state.balance - BigInt(state.reserved)
              : 0n,
          ),
        }),
      );
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

test("Blue market lending confirms an exact withdrawal before submitting the fill", async () => {
  const progress: TransactionState[] = [];
  await fillQuote(
    deployment,
    session,
    digest,
    2000n,
    2000n,
    0n,
    (step) => progress.push(step),
    source,
  );
  expect(state.writes).toEqual(["withdraw", "fill"]);
  expect(state.simulate.mock.calls[0][0]).toMatchObject({
    functionName: "withdraw",
    args: [{}, 2000n, 0n, source.callback, account],
  });
  expect(
    progress.some(
      (step) =>
        step.phase !== "review" &&
        step.completedSteps?.some((s) => s.label === "Blue withdrawal"),
    ),
  ).toBe(true);
});

test("reserved Blue funds cannot trigger a withdrawal or fill", async () => {
  state.available = "1000";
  await expect(
    fillQuote(deployment, session, digest, 2000n, 2000n, 0n, () => {}, source),
  ).rejects.toThrow("unreserved");
  expect(state.writes).toEqual([]);
});

test("wallet source skips Blue withdrawal", async () => {
  state.balance = 5000n;
  await fillQuote(deployment, session, digest, 2000n, 2000n, 0n, () => {}, {
    type: "wallet",
  });
  expect(state.writes).toEqual(["fill"]);
});

test("a failed fill after withdrawal leaves the funds in the wallet", async () => {
  state.failFill = true;
  await expect(
    fillQuote(deployment, session, digest, 2000n, 2000n, 0n, () => {}, source),
  ).rejects.toThrow("no longer fillable");
  expect(state.writes).toEqual(["withdraw"]);
  expect(state.balance).toBe(2000n);
});

test("a Blue-funded limit cannot silently deposit wallet funds when the Blue balance falls", async () => {
  state.available = "1000";
  state.balance = 10000n;
  await expect(
    publishQuote(
      deployment,
      session,
      {
        buy: true,
        cap: "0.002",
        apr: "5.25",
        tenor: quote.tenor,
        hours: 24,
        funding: "blue",
        blueMarket: source.market,
        salt: source.salt,
        collateralPerUnitWad: 0n,
        maxWeth: "",
      },
      () => {},
    ),
  ).rejects.toThrow("Insufficient unreserved funds");
  expect(state.writes).toEqual([]);
});

const walletLimit = {
  buy: true,
  cap: "0.002",
  apr: "5.25",
  tenor: quote.tenor,
  hours: 24,
  funding: "wallet",
  blueMarket: source.market,
  salt: source.salt,
  collateralPerUnitWad: 0n,
  maxWeth: "",
} as const;

test("wallet limits deposit into the selected Blue market before publishing a Blue-backed quote", async () => {
  state.balance = 5000n;
  state.available = "0";
  const progress: TransactionState[] = [];
  await publishQuote(deployment, session, walletLimit, (step) =>
    progress.push(step),
  );
  expect(state.writes).toEqual(["createBlueBuyCallback", "supply"]);
  expect(state.balance).toBe(3000n);
  const supply = state.simulate.mock.calls.find(
    ([call]) => call.functionName === "supply",
  )?.[0];
  expect(supply).toMatchObject({
    address: addr(12),
    args: [{}, 2000n, 0n, source.callback, "0x"],
  });
  const published = vi
    .mocked(fetch)
    .mock.calls.find(([url]) => String(url).includes("/quotes?"));
  const body = JSON.parse(published?.[1]?.body as string);
  expect(body.quote.blueMarketId).toBe(source.market);
  expect(body.quote.salt).toBe(source.salt);
  expect(
    progress.some(
      (step) =>
        step.phase !== "review" &&
        step.completedSteps?.some((s) => s.label === "Blue deposit"),
    ),
  ).toBe(true);
});

test("retrying publication reuses confirmed Blue funding without depositing twice", async () => {
  state.balance = 5000n;
  state.available = "0";
  state.publishFails = true;
  await expect(
    publishQuote(deployment, session, walletLimit, () => {}),
  ).rejects.toThrow("Publication unavailable");
  expect(state.balance).toBe(3000n);
  state.publishFails = false;
  await publishQuote(deployment, session, walletLimit, () => {});
  expect(state.writes).toEqual(["createBlueBuyCallback", "supply"]);
  expect(state.balance).toBe(3000n);
});

test("wallet limits cannot deposit funds reserved by existing wallet quotes", async () => {
  state.balance = 5000n;
  state.reserved = "4000";
  state.available = "0";
  await expect(
    publishQuote(deployment, session, walletLimit, () => {}),
  ).rejects.toThrow("unreserved wallet funds");
  expect(state.writes).toEqual([]);
});

test("wallet deposits approve Blue for only the shortfall and reuse the callback", async () => {
  state.balance = 5000n;
  state.available = "1000";
  state.callback = source.callback;
  state.allowance = 0n;
  await publishQuote(deployment, session, walletLimit, () => {});
  expect(state.writes).toEqual(["approve", "supply"]);
  expect(state.write.mock.calls[0][0]).toMatchObject({
    address: deployment.loanToken,
    functionName: "approve",
    args: [addr(12), 1000n],
  });
  expect(state.balance).toBe(4000n);
});

test("rejecting the quote signature keeps the confirmed deposit and retry reuses it", async () => {
  state.balance = 5000n;
  state.available = "0";
  state.sign.mockRejectedValueOnce(new Error("Signature rejected"));
  await expect(
    publishQuote(deployment, session, walletLimit, () => {}),
  ).rejects.toThrow("Signature rejected");
  expect(state.balance).toBe(3000n);
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => String(url).includes("/quotes?")),
  ).toBe(false);
  await publishQuote(deployment, session, walletLimit, () => {});
  expect(state.writes).toEqual(["createBlueBuyCallback", "supply"]);
});

test("a zero-share deposit is rejected before funds move or a quote is signed", async () => {
  state.balance = 5000n;
  state.available = "0";
  state.callback = source.callback;
  state.simulate.mockImplementation(async (request) => ({
    request,
    result: [2000n, 0n],
  }));
  await expect(
    publishQuote(deployment, session, walletLimit, () => {}),
  ).rejects.toThrow("zero Blue shares");
  expect(state.writes).toEqual([]);
  expect(state.sign).not.toHaveBeenCalled();
});

test("an unconfirmed deposit cannot publish or sign a quote", async () => {
  state.balance = 5000n;
  state.available = "0";
  state.callback = source.callback;
  state.receipt.mockResolvedValue({
    status: "reverted",
    transactionHash: id(1),
    logs: [],
  });
  await expect(
    publishQuote(deployment, session, walletLimit, () => {}),
  ).rejects.toThrow("reverted");
  expect(state.sign).not.toHaveBeenCalled();
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => String(url).includes("/quotes?")),
  ).toBe(false);
});

test("Blue-funded limits use existing funds without any wallet deposit", async () => {
  await publishQuote(
    deployment,
    session,
    { ...walletLimit, funding: "blue" },
    () => {},
  );
  expect(state.writes).toEqual([]);
  expect(state.sign).toHaveBeenCalledOnce();
});

test("Blue share rounding reduces the quote by one base unit without an extra deposit on retry", async () => {
  state.balance = 5000n;
  state.available = "0";
  state.roundingLoss = 1n;
  state.publishFails = true;
  await expect(
    publishQuote(deployment, session, walletLimit, () => {}),
  ).rejects.toThrow("Publication unavailable");
  expect(state.balance).toBe(3000n);
  state.publishFails = false;
  await publishQuote(deployment, session, walletLimit, () => {});
  expect(state.writes).toEqual(["createBlueBuyCallback", "supply"]);
  const posts = vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).includes("/quotes?"));
  expect(JSON.parse(posts.at(-1)?.[1]?.body as string).quote.maxAssets).toBe(
    "1999",
  );
});

test("borrow publication rejects missing collateral before approval or signing", async () => {
  state.balance = 0n;
  await expect(
    publishQuote(
      deployment,
      session,
      {
        ...walletLimit,
        buy: false,
        maxWeth: "0.25",
        collateralPerUnitWad: 1000000000000000000n,
      },
      () => {},
    ),
  ).rejects.toThrow("Insufficient unreserved wallet collateral");
  expect(state.writes).toEqual([]);
  expect(state.sign).not.toHaveBeenCalled();
});

test("borrow publication checks raw collateral units for an 8-decimal token and accepts a fully funded quote", async () => {
  const btc = {
    ...deployment,
    collateralSymbol: "cbBTC",
    collateralDecimals: 8,
  };
  state.verified = {
    ...state.verified,
    collateralSymbol: "cbBTC",
    collateralDecimals: 8,
  };
  const input = {
    ...walletLimit,
    buy: false,
    maxWeth: "0.25",
    collateralPerUnitWad: 1000000000000000000n,
  };
  state.balance = 24999999n;
  await expect(publishQuote(btc, session, input, () => {})).rejects.toThrow(
    "Insufficient unreserved wallet collateral",
  );
  expect(state.sign).not.toHaveBeenCalled();
  state.balance = 25000000n;
  await expect(
    publishQuote(btc, session, input, () => {}),
  ).resolves.toHaveProperty("id");
  expect(state.sign).toHaveBeenCalledTimes(1);
});

test("collateral lock requests cannot silently publish a wallet-backed quote", async () => {
  await expect(
    publishQuote(
      deployment,
      session,
      {
        ...walletLimit,
        buy: false,
        maxWeth: "0.25",
        collateralPerUnitWad: 1000000000000000000n,
        lockCollateral: true,
      },
      () => {},
    ),
  ).rejects.toThrow("Collateral locking is not available yet");
  expect(state.read).not.toHaveBeenCalled();
  expect(state.writes).toEqual([]);
  expect(state.sign).not.toHaveBeenCalled();
});

const borrowLimit = {
  ...walletLimit,
  buy: false,
  maxWeth: "0.000000000000002",
  collateralPerUnitWad: 1000000000000000000n,
};
test("borrow approval includes existing commitments without lowering sufficient allowance", async () => {
  state.balance = 10000n;
  state.reserved = "6000";
  state.allowance = 1000n;
  await publishQuote(deployment, session, borrowLimit, () => {});
  expect(
    state.write.mock.calls.find(
      ([call]) => call.functionName === "approve",
    )?.[0],
  ).toMatchObject({ args: [deployment.product, 8000n] });
  state.write.mockClear();
  state.allowance = 9000n;
  await publishQuote(deployment, session, borrowLimit, () => {});
  expect(
    state.write.mock.calls.some(([call]) => call.functionName === "approve"),
  ).toBe(false);
});
test("borrow publication rejects aggregate overcommitment before signing", async () => {
  state.balance = 7000n;
  state.reserved = "6000";
  await expect(
    publishQuote(deployment, session, borrowLimit, () => {}),
  ).rejects.toThrow("Insufficient unreserved wallet collateral");
  expect(state.sign).not.toHaveBeenCalled();
});
