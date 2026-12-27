import { archiveExpiredQuotes, startExpiryCleanup } from "./expiry-cleanup.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  getAddress,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  type Deployment,
  type Quote,
  type SignedQuote,
  digestQuote,
  NO_BLUE_MARKET,
} from "../../../packages/sdk/src/index.ts";
import { Book } from "./book.ts";
import { QuoteStore } from "./store.ts";
import { walletReservations } from "./wallet-reservations.ts";
import {
  readWalletFunding,
  collateralRequirement,
} from "../../web/src/wallet-funding.ts";
import { createBookServer } from "./server.ts";

const id = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const addr = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
const wallet = addr(1);
const callback = addr(2);
const salt = id(3);
const params = {
  loanToken: addr(4),
  collateralToken: addr(5),
  oracle: addr(6),
  irm: addr(7),
  lltv: 800000000000000000n,
};
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "blue-reservations-"));
  directories.push(directory);
  const deployment: Deployment = {
    supportsExactApr: true,
    network: "ethereum",
    chainId: 31337,
    product: addr(8),
    core: addr(9),
    blue: addr(10),
    blueFactory: addr(11),
    tradingMarketId: id(15),
    policyHash: id(12),
    wrapped: params.collateralToken,
    wrappedIndex: 0,
    tenors: [2592000, 7776000],
    loanSymbol: "USDC",
    loanDecimals: 6,
    collateralSymbol: "WETH",
    collateralDecimals: 18,
    market: {
      chainId: 1n,
      midnight: addr(9),
      loanToken: params.loanToken,
      collateralParams: [
        {
          token: params.collateralToken,
          lltv: params.lltv,
          liquidationCursor: 0n,
          oracle: params.oracle,
        },
      ],
      maturity: 0n,
      rcfThreshold: 0n,
      enterGate: zeroAddress,
      liquidatorGate: zeroAddress,
    },
  };
  const state = {
    now: BigInt(Math.floor(Date.now() / 1000)),
    block: 100n,
    assets: 10000n,
    callback: callback as Address,
    fail: false,
    allowance: 10000n,
    posted: new Map<string, bigint>(),
    consumed: new Map<string, bigint>(),
    cancelled: new Set<string>(),
  };
  const readContract = vi.fn(
    async (call: {
      address: Address;
      functionName: string;
      args: unknown[];
      blockNumber?: bigint;
    }) => {
      if (state.fail) throw new Error("RPC unavailable");
      expect(call.blockNumber).toBe(state.block);
      if (call.functionName === "isTenorAllowed") return true;
      if (call.functionName === "idToMarketParams") return params;
      if (call.functionName === "callbackOf") return state.callback;
      if (call.functionName === "blueBidCapacity")
        return [state.callback, state.assets];
      if (call.functionName === "balanceOf") return state.assets;
      if (call.functionName === "allowance") return state.allowance;
      const quote = call.args[0] as Quote;
      const digest = digestQuote(deployment.chainId, call.address, quote);
      if (call.functionName === "validateQuote") return digest;
      if (call.functionName === "quoteStatus") {
        const consumed = state.consumed.get(digest) ?? 0n;
        return [
          digest,
          id(0),
          consumed,
          quote.maxAssets > consumed ? quote.maxAssets - consumed : 0n,
          state.cancelled.has(digest),
          state.posted.get(digest) ?? 0n,
        ];
      }
      throw new Error(`Unexpected read ${call.functionName}`);
    },
  );
  const client = {
    readContract,
    getBlock: async () => ({ number: state.block, timestamp: state.now }),
    simulateContract: async (call: {
      functionName: string;
      blockNumber: bigint;
    }) => {
      expect(call).toMatchObject({
        functionName: "marketTerms",
        blockNumber: state.block,
      });
      return { result: { tickSpacing: 4 } };
    },
  } as unknown as PublicClient;
  const book = new Book(
    client,
    deployment,
    new QuoteStore(join(directory, "one")),
    0n,
  );
  const other = new Book(
    client,
    { ...deployment, product: addr(13) },
    new QuoteStore(join(directory, "two")),
    0n,
  );
  const signed = (overrides: Partial<Quote> = {}): SignedQuote => ({
    signature: `0x${"00".repeat(65)}`,
    quote: {
      maker: wallet,
      buy: false,
      tenor: 2592000,
      start: state.now,
      expiry: state.now + 3600n,
      tick: 4300,
      maxAssets: 6000n,
      continuousFeeCap: 0,
      allowedTaker: zeroAddress,
      tradingMarketId: deployment.tradingMarketId,
      policyHash: deployment.policyHash,
      salt,
      collateralPerUnitWad: 1000000000000000000n,
      maxCollateral: 6000n,
      blueMarketId: NO_BLUE_MARKET,
      revolving: false,
      lockCollateral: false,
      ...overrides,
    },
  });
  const put = async (source: Book, quote: SignedQuote) => {
    const digest = digestQuote(deployment.chainId, source.product, quote.quote);
    await source.store.put(digest, quote);
    return digest;
  };
  return { book, other, signed, put, state, readContract };
}

test("wallet reservations share balances across spenders, isolate allowances and deduplicate books", async () => {
  const { book, other, signed, put } = await setup();
  await put(book, signed());
  await put(
    other,
    signed({ salt: id(30), maxCollateral: 2000n, tenor: 7776000 }),
  );
  const funding = await walletReservations(
    book,
    [book, other, book],
    wallet,
    false,
  );
  expect(funding).toMatchObject({
    reserved: 6000n,
    balanceReserved: 8000n,
    availableToQuote: 2000n,
  });
  const shared = new Book(
    book.client,
    { ...other.deployment, product: book.product },
    other.store,
    0n,
  );
  expect(
    await walletReservations(book, [book, shared], wallet, false),
  ).toMatchObject({ reserved: 8000n, balanceReserved: 8000n });
  const isolated = new Book(
    book.client,
    { ...other.deployment, chainId: 1 },
    other.store,
    0n,
  );
  expect(
    (await walletReservations(book, [book, isolated], wallet, false))
      .balanceReserved,
  ).toBe(6000n);
  const differentToken = new Book(
    book.client,
    { ...other.deployment, wrapped: addr(99) },
    other.store,
    0n,
  );
  expect(
    (await walletReservations(book, [book, differentToken], wallet, false))
      .balanceReserved,
  ).toBe(6000n);
});

test("partial fills, cancellation, expiry, exhausted quotes and escrow release wallet reservations", async () => {
  const { book, signed, put, state } = await setup();
  const first = await put(book, signed());
  state.posted.set(first, 2000n);
  state.consumed.set(first, 2000n);
  await put(book, signed({ salt: id(31), expiry: state.now - 1n }));
  const cancelled = await put(book, signed({ salt: id(32) }));
  state.cancelled.add(cancelled);
  const exhausted = await put(book, signed({ salt: id(33) }));
  state.consumed.set(exhausted, 6000n);
  await put(book, signed({ salt: id(34), lockCollateral: true }));
  await put(book, signed({ salt: id(35), maker: addr(90) }));
  expect((await walletReservations(book, [book], wallet, false)).reserved).toBe(
    4000n,
  );
});

test("concurrent borrower publication admits only available aggregate balance and replay stays idempotent", async () => {
  const { book, other, signed } = await setup();
  const a = signed();
  const b = signed({ salt: id(50) });
  const results = await Promise.allSettled([
    book.publish(a, [book, other]),
    other.publish(b, [book, other]),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  expect(await book.publish(a, [book, other])).toMatchObject({
    created: false,
  });
});

test("borrow admission fails closed on aggregate allowance and stale chain reads", async () => {
  const { book, signed, state } = await setup();
  state.allowance = 5000n;
  await expect(book.publish(signed())).rejects.toThrow(
    "aggregate quote requirement",
  );
  state.now -= 1000n;
  await expect(book.publish(signed())).rejects.toThrow("stale");
});

test("HTTP reservation and publish endpoints enforce the same funding view", async () => {
  const { book, other, signed, put } = await setup();
  await put(other, signed());
  const server = createBookServer(
    new Map([
      ["one", book],
      ["two", other],
    ]),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address() as { port: number };
    const base = `http://127.0.0.1:${address.port}`;
    const funding = await (
      await fetch(`${base}/reserved?deployment=one&wallet=${wallet}&side=ask`)
    ).json();
    expect(funding).toMatchObject({
      reserved: "0",
      balanceReserved: "6000",
      availableToQuote: "4000",
    });
    const response = await fetch(`${base}/quotes?deployment=one`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(signed({ salt: id(60) }), (_, v) =>
        typeof v === "bigint" ? String(v) : v,
      ),
    });
    expect(response.ok).toBe(false);
    expect(await response.text()).toContain(
      "Insufficient unreserved wallet collateral",
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((e) => (e ? reject(e) : resolve())),
    );
  }
});

test("HTTP client returns the authoritative borrower requirement and fails closed on overcommitment", async () => {
  const { book, signed, put } = await setup();
  await put(book, signed());
  const server = createBookServer(new Map([["one", book]]));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const nativeFetch = globalThis.fetch;
  try {
    const address = server.address() as { port: number };
    vi.stubGlobal("fetch", (path: string, options?: RequestInit) =>
      nativeFetch(
        `http://127.0.0.1:${address.port}${path.replace(/^\/api/, "")}`,
        options,
      ),
    );
    const funding = await readWalletFunding("one", wallet);
    expect(collateralRequirement(funding, 3000n)).toBe(9000n);
    expect(() => collateralRequirement(funding, 5000n)).toThrow(
      "Insufficient unreserved",
    );
  } finally {
    vi.unstubAllGlobals();
    await new Promise<void>((resolve, reject) =>
      server.close((e) => (e ? reject(e) : resolve())),
    );
  }
});

test("admission rereads funding when a block changes and duplicate concurrent publication reserves once", async () => {
  const { book, signed, state } = await setup();
  let reads = 0;
  vi.spyOn(book, "snapshot").mockImplementation(async () => {
    reads++;
    if (reads === 2) {
      state.block++;
      state.assets = 5000n;
    }
    return { blockNumber: state.block, timestamp: state.now, stale: false };
  });
  await expect(book.publish(signed())).rejects.toThrow(
    "Insufficient unreserved",
  );
  state.assets = 10000n;
  const results = await Promise.all([
    book.publish(signed()),
    book.publish(signed()),
  ]);
  expect(results.map((r) => r.created)).toEqual([true, false]);
  expect((await walletReservations(book, [book], wallet, false)).reserved).toBe(
    6000n,
  );
});

test("same spender admission requires the previous remaining allowance plus the new quote", async () => {
  const { book, signed, state } = await setup();
  state.assets = 20000n;
  state.allowance = 6000n;
  await book.publish(signed());
  await expect(book.publish(signed({ salt: id(70) }))).rejects.toThrow(
    "aggregate quote requirement",
  );
});

test("wallet bids using collateral token share the balance without sharing the product allowance", async () => {
  const { book, other, signed, put } = await setup();
  const loanBook = new Book(
    book.client,
    {
      ...other.deployment,
      market: {
        ...other.deployment.market,
        loanToken: book.deployment.wrapped,
      },
    },
    other.store,
    0n,
  );
  await put(
    loanBook,
    signed({ buy: true, maxCollateral: 0n, collateralPerUnitWad: 0n }),
  );
  const funding = await walletReservations(
    book,
    [book, loanBook],
    wallet,
    false,
  );
  expect(funding).toMatchObject({
    reserved: 0n,
    balanceReserved: 6000n,
    availableToQuote: 4000n,
  });
  await expect(book.publish(signed(), [book, loanBook])).rejects.toThrow(
    "Insufficient unreserved",
  );
});

test("expiry archival is inclusive, durable and preserves publication history and idempotency", async () => {
  const { book, signed, state } = await setup();
  const quote = signed({ expiry: state.now });
  const digest = digestQuote(
    book.deployment.chainId,
    book.product,
    quote.quote,
  );
  const publication = {
    receivedAt: state.now,
    blockNumber: state.block,
    timestamp: state.now,
  };
  await book.store.put(digest, quote, publication);
  expect(await book.store.archiveExpired(state.now)).toBe(0);
  expect(await book.store.active(state.now)).toHaveLength(1);
  expect(await book.store.archiveExpired(state.now + 1n)).toBe(1);
  const restarted = new QuoteStore(book.store.directory);
  expect(await restarted.active(state.now + 1n)).toEqual([]);
  expect(await restarted.get(digest)).toEqual(quote);
  expect(await restarted.all()).toMatchObject([{ id: digest, publication }]);
  expect(await restarted.put(digest, quote)).toBe(false);
  expect(await book.publish(quote)).toMatchObject({ created: false });
  await restarted.restoreUnexpired(state.now);
  expect(await restarted.active(state.now)).toHaveLength(1);
});

test("cleanup uses fresh chain time and retains temporarily unfillable nonexpired quotes", async () => {
  const { book, signed, put, state } = await setup();
  const expired = await put(book, signed({ expiry: state.now - 1n }));
  const live = await put(book, signed({ salt: id(80) }));
  state.assets = 0n;
  state.allowance = 0n;
  expect(await archiveExpiredQuotes([book, book])).toBe(1);
  expect((await book.store.active(state.now)).map((row) => row.id)).toEqual([
    live,
  ]);
  expect(await book.store.get(expired)).not.toBeNull();
  state.now -= 1000n;
  await expect(archiveExpiredQuotes([book])).rejects.toThrow("stale");
  expect(await book.store.get(live)).not.toBeNull();
});

test("cleanup starts immediately, skips overlapping ticks and stops its timer", async () => {
  vi.useFakeTimers();
  let release!: (snapshot: {
    blockNumber: bigint;
    timestamp: bigint;
    stale: boolean;
  }) => void;
  const snapshot = vi.fn(
    () =>
      new Promise<{ blockNumber: bigint; timestamp: bigint; stale: boolean }>(
        (resolve) => {
          release = resolve;
        },
      ),
  );
  const restoreUnexpired = vi.fn(async () => {});
  const archiveExpired = vi.fn(async () => 0);
  const book = {
    snapshot,
    store: { directory: "cleanup-fixture", restoreUnexpired, archiveExpired },
  } as unknown as Book;
  const stop = startExpiryCleanup([book], 100);
  try {
    await vi.advanceTimersByTimeAsync(500);
    expect(snapshot).toHaveBeenCalledTimes(1);
    release({ blockNumber: 1n, timestamp: 100n, stale: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(archiveExpired).toHaveBeenCalledWith(100n);
    await vi.advanceTimersByTimeAsync(100);
    expect(snapshot).toHaveBeenCalledTimes(2);
    release({ blockNumber: 2n, timestamp: 101n, stale: false });
    await vi.advanceTimersByTimeAsync(0);
    await stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(snapshot).toHaveBeenCalledTimes(2);
  } finally {
    await stop();
    vi.useRealTimers();
  }
});

test("expired quotes disappear from active book listings before the periodic archive runs", async () => {
  const { book, signed, put, state } = await setup();
  await put(book, signed({ expiry: state.now - 1n }));
  expect(await book.list(2592000, book.deployment.policyHash)).toMatchObject({
    tickSpacing: 4,
    asks: [],
    bids: [],
  });
  expect(await book.store.all()).toHaveLength(1);
});

test("one unavailable book does not block expiry archival for other books", async () => {
  const { book, other, signed, put, state } = await setup();
  await put(other, signed({ expiry: state.now - 1n }));
  vi.spyOn(book, "snapshot").mockRejectedValue(new Error("RPC unavailable"));
  await expect(archiveExpiredQuotes([book, other])).rejects.toThrow(
    "RPC unavailable",
  );
  expect(await other.store.active(state.now)).toEqual([]);
  expect(await other.store.all()).toHaveLength(1);
});
