import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  encodeAbiParameters,
  getAddress,
  keccak256,
  parseAbiParameters,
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
import { blueReservations } from "./blue-reservations.ts";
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
const marketId = keccak256(
  encodeAbiParameters(
    parseAbiParameters(
      "(address loanToken, address collateralToken, address oracle, address irm, uint256 lltv)",
    ),
    [params],
  ),
);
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
    network: "ethereum",
    chainId: 31337,
    product: addr(8),
    core: addr(9),
    blue: addr(10),
    blueFactory: addr(11),
    template: id(12),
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
      if (call.functionName === "idToMarketParams") return params;
      if (call.functionName === "callbackOf") return state.callback;
      if (call.functionName === "blueBidCapacity")
        return [state.callback, state.assets];
      if (
        call.functionName === "balanceOf" ||
        call.functionName === "allowance"
      )
        return state.assets;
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
          0n,
        ];
      }
      throw new Error(`Unexpected read ${call.functionName}`);
    },
  );
  const client = {
    readContract,
    getBlock: async () => ({ number: state.block, timestamp: state.now }),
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
      buy: true,
      tenor: 2592000,
      start: state.now,
      expiry: state.now + 3600n,
      tick: 4300,
      maxAssets: 6000n,
      continuousFeeCap: 0,
      allowedTaker: zeroAddress,
      templateCommitment: deployment.template,
      salt,
      wethPerUnitWad: 0n,
      maxWeth: 0n,
      blueMarketId: marketId,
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

test("RPC discovers funding without a stored quote and rechecks existing funding", async () => {
  const { book, state } = await setup();
  const funding = () => blueReservations(book, [book], wallet, marketId, salt);
  expect(await funding()).toMatchObject({
    reserved: 0n,
    withdrawable: 10000n,
    availableToQuote: 10000n,
    positions: [{ callback, salt }],
  });
  state.assets = 8000n;
  expect((await funding()).availableToQuote).toBe(8000n);
  state.callback = zeroAddress;
  expect((await funding()).availableToQuote).toBe(0n);
  state.fail = true;
  await expect(funding()).rejects.toThrow("RPC unavailable");
});

test("creation reserves, fills consume, cancellation and expiry release unfilled budgets", async () => {
  const { book, signed, put, state } = await setup();
  const digest = await put(book, signed());
  const funding = () => blueReservations(book, [book], wallet, marketId, salt);
  expect(await funding()).toMatchObject({
    reserved: 6000n,
    withdrawable: 10000n,
    availableToQuote: 4000n,
  });
  state.consumed.set(digest, 2000n);
  state.assets = 8000n;
  expect(await funding()).toMatchObject({
    reserved: 4000n,
    withdrawable: 8000n,
    availableToQuote: 4000n,
  });
  state.assets = 1000n;
  expect((await funding()).availableToQuote).toBe(0n);
  state.cancelled.add(digest);
  expect((await funding()).reserved).toBe(0n);
  state.cancelled.clear();
  state.now += 3600n;
  expect((await funding()).reserved).toBe(4000n); // expiry is inclusive
  state.now += 1n;
  expect((await funding()).reserved).toBe(0n);
});

test("reservations span products and tenors but isolate wallet, market, callback and chain", async () => {
  const { book, other, signed, put } = await setup();
  await put(book, signed({ maxAssets: 2000n }));
  await put(
    other,
    signed({
      maxAssets: 3000n,
      tenor: 7776000,
      start: BigInt(Math.floor(Date.now() / 1000)) + 1800n,
    }),
  );
  await put(book, signed({ maker: addr(14) }));
  await put(book, signed({ blueMarketId: id(15) }));
  await put(book, signed({ blueMarketId: NO_BLUE_MARKET }));
  await put(book, signed({ salt: id(16), maxAssets: 1000n }));
  const unrelated = new Book(
    book.client,
    { ...other.deployment, chainId: 10 },
    other.store,
    0n,
  );
  const books = [book, other, book, unrelated];
  expect(
    await blueReservations(book, books, wallet, marketId, salt),
  ).toMatchObject({ reserved: 5000n, availableToQuote: 5000n });
  const all = await blueReservations(book, books, wallet, marketId);
  expect(all.positions).toHaveLength(2);
  expect(all.reserved).toBe(6000n);
});

test("concurrent publications across products cannot reserve the same capacity; replay is idempotent", async () => {
  const { book, other, signed, state } = await setup();
  const quote = signed();
  const results = await Promise.allSettled([
    book.publish(quote, [book, other]),
    other.publish(quote, [book, other]),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find((r) => r.status === "rejected")).toMatchObject({
    reason: new RangeError("Insufficient unreserved Morpho Blue funds"),
  });
  const accepted = (await book.store.all()).length ? book : other;
  state.assets = 0n;
  expect(await accepted.publish(quote, [book, other])).toMatchObject({
    created: false,
  });
  state.assets = 10000n;
  await expect(
    accepted.publish(signed({ tick: 4301, maxAssets: 4000n }), [book, other]),
  ).resolves.toMatchObject({ created: true });
});

test("reservation and funding reads use one block and fail closed on a stale chain", async () => {
  const { book, signed, put, state } = await setup();
  await put(book, signed());
  state.now -= 121n;
  await expect(
    blueReservations(book, [book], wallet, marketId, salt),
  ).rejects.toThrow("stale");
  await expect(book.publish(signed({ tick: 4301 }))).rejects.toThrow("stale");
});

test("reserved API keeps wallet accounting separate and exposes Blue positions and live availability", async () => {
  const { book, other, signed, put, state } = await setup();
  await put(book, signed());
  await put(other, signed({ maxAssets: 1000n }));
  await put(book, signed({ blueMarketId: NO_BLUE_MARKET, maxAssets: 2000n }));
  const server = createBookServer(
    new Map([
      ["one", book],
      ["two", other],
    ]),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const info = server.address();
    if (!info || typeof info === "string")
      throw new Error("Missing server port");
    const base = `http://127.0.0.1:${info.port}`;
    const path = `/reserved?deployment=one&wallet=${wallet}&side=bid`;
    expect(await (await fetch(base + path)).json()).toMatchObject({
      reserved: "2000",
    });
    const bluePath = `${base}${path}&funding=blue&blueMarket=${marketId}&salt=${salt}`;
    expect(await (await fetch(bluePath)).json()).toMatchObject({
      reserved: "7000",
      withdrawable: "10000",
      availableToQuote: "3000",
      positions: [{ callback, salt }],
    });
    expect((await fetch(`${base}${path}&funding=blue`)).status).toBe(400);
    state.fail = true;
    expect((await fetch(bluePath)).status).toBe(503);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
