import { createClient } from "@libsql/client";
import { LibsqlStore } from "./libsql-store.ts";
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

async function setup(sql = false) {
  const db = sql ? createClient({ url: "file::memory:" }) : undefined;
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
    db
      ? await LibsqlStore.open(db, "one")
      : new QuoteStore(join(directory, "one")),
    0n,
  );
  const other = new Book(
    client,
    { ...deployment, product: addr(13) },
    db
      ? await LibsqlStore.open(db, "two")
      : new QuoteStore(join(directory, "two")),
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
      tradingMarketId: deployment.tradingMarketId,
      policyHash: deployment.policyHash,
      salt,
      collateralPerUnitWad: 0n,
      maxCollateral: 0n,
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
  return { db, book, other, signed, put, state, readContract };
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

test("portfolio funding sources deduplicate archived and active quotes for the wallet and chain", async () => {
  const { book, other, signed, put, state, readContract } = await setup();
  await put(book, signed({ start: state.now - 2n, expiry: state.now - 1n }));
  const archiveOnlySalt = id(93);
  await put(
    book,
    signed({
      start: state.now - 2n,
      expiry: state.now - 1n,
      salt: archiveOnlySalt,
    }),
  );
  await book.store.archiveExpired(state.now);
  const liveId = await put(other, signed({ tenor: 7776000 }));
  await put(other, signed({ maker: addr(90), salt: id(91) }));
  await put(other, signed({ blueMarketId: NO_BLUE_MARKET, salt: id(92) }));
  const server = createBookServer(
    new Map([
      ["one", book],
      ["two", other],
    ]),
  );
  try {
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing port");
    const url = `http://127.0.0.1:${address.port}/blue-funding-sources?wallet=${wallet}`;
    const response = await fetch(`${url}&chainId=${book.deployment.chainId}`);
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({
      chainId: book.deployment.chainId,
      sources: expect.arrayContaining([
        {
          factory: book.deployment.blueFactory,
          marketId,
          salt,
          profile: expect.any(Object),
          quotes: expect.arrayContaining([
            expect.objectContaining({
              id: liveId,
              product: other.product,
              tradingMarketId: other.deployment.tradingMarketId,
              tenor: 7776000,
            }),
            expect.objectContaining({ product: book.product, tenor: 2592000 }),
          ]),
        },
        {
          factory: book.deployment.blueFactory,
          marketId,
          salt: archiveOnlySalt,
          profile: expect.any(Object),
          quotes: [
            expect.objectContaining({ product: book.product, tenor: 2592000 }),
          ],
        },
      ]),
    });
    expect(data.sources).toHaveLength(2);
    await expect((await fetch(`${url}&chainId=1`)).json()).resolves.toEqual({
      chainId: 1,
      sources: [],
    });
    expect(readContract).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test.each([true, false])(
  "creation reserves, fills consume, cancellation and expiry release unfilled budgets (SQL %s)",
  async (sql) => {
    const { db, book, signed, put, state } = await setup(sql);
    const digest = await put(book, signed());
    const funding = () =>
      blueReservations(book, [book], wallet, marketId, salt);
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
    db?.close();
  },
);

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

test.each([true, false])(
  "concurrent publications across products cannot reserve the same capacity; replay is idempotent (SQL %s)",
  async (sql) => {
    const { db, book, other, signed, state } = await setup(sql);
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
    db?.close();
  },
);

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

test("file libSQL persists exact quote metadata, invalidates active scans and restores archived rows", async () => {
  const { signed } = await setup();
  const url = "file:" + join(directories.at(-1) ?? tmpdir(), "quotes.db");
  let db = createClient({ url });
  try {
    const store = await LibsqlStore.open(db, "8453/one");
    const q = signed({ maxAssets: 2n ** 127n, expiry: 2n ** 63n });
    const meta = { receivedAt: 123n, blockNumber: 2n ** 56n, timestamp: 123n };
    const execute = vi.spyOn(db, "execute");
    expect(await store.active(0n)).toEqual([]);
    await store.active(0n);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(
      (
        await Promise.all([
          store.put(id(1), q, meta),
          store.put(id(1), q, meta),
        ])
      ).sort(),
    ).toEqual([false, true]);
    expect(await store.active(q.quote.expiry)).toHaveLength(1);
    expect(await store.archiveExpired(q.quote.expiry)).toBe(0);
    expect(await store.archiveExpired(q.quote.expiry + 1n)).toBe(1);
    expect(await store.active(0n)).toEqual([]);
    db.close();
    db = createClient({ url });
    const reopened = await LibsqlStore.open(db, "8453/one");
    expect(await reopened.get(id(1))).toEqual(q);
    expect(await reopened.put(id(1), q)).toBe(false);
    expect(await reopened.all()).toEqual([
      { id: id(1), signed: q, publication: meta },
    ]);
    expect(await (await LibsqlStore.open(db, "8453/two")).all()).toEqual([]);
    expect(await (await LibsqlStore.open(db, "1/one")).all()).toEqual([]);
    await reopened.restoreUnexpired(q.quote.expiry);
    expect(await reopened.active(q.quote.expiry)).toHaveLength(1);
  } finally {
    db.close();
  }
});

test("one product isolates trading IDs while reserving the same Blue deposit across SQL books", async () => {
  const { book, other, signed, db } = await setup(true);
  try {
    const second = new Book(
      book.client,
      { ...book.deployment, tradingMarketId: id(77) },
      other.store,
      0n,
    );
    const books = [book, second];
    await expect(second.publish(signed(), books)).rejects.toThrow(
      "market mismatch",
    );
    const results = await Promise.allSettled([
      book.publish(signed(), books),
      second.publish(signed({ tradingMarketId: id(77) }), books),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      (await book.store.all()).length + (await second.store.all()).length,
    ).toBe(1);
  } finally {
    db?.close();
  }
});

test("delisting retains unexpired SQL reservations until onchain cancellation", async () => {
  const { book, db, signed, state } = await setup(true);
  if (!db) throw new Error("missing database");
  try {
    const prefix = "31337/product/v4/" + book.deployment.policyHash + "/";
    const trade = book.deployment.tradingMarketId;
    const store = await LibsqlStore.open(db, prefix + trade);
    const retired = new Book(book.client, book.deployment, store, 0n);
    const incoming = new Book(
      book.client,
      { ...book.deployment, tradingMarketId: id(77) },
      await LibsqlStore.open(db, prefix + id(77)),
      0n,
    );
    const original = signed();
    const { id: digest } = await retired.publish(original);
    expect(await LibsqlStore.outstandingMarkets(db, prefix, state.now)).toEqual(
      [trade],
    );
    expect(
      await LibsqlStore.outstandingMarkets(
        db,
        prefix,
        original.quote.expiry + 1n,
      ),
    ).toEqual([]);
    expect(
      await LibsqlStore.outstandingMarkets(db, "1/product/", state.now),
    ).toEqual([]);
    expect(await store.get(digest)).toEqual(original);
    const publish = () =>
      incoming.publish(signed({ tradingMarketId: id(77) }), [
        incoming,
        retired,
      ]);
    await expect(publish()).rejects.toThrow("Insufficient unreserved");
    state.cancelled.add(digest);
    await expect(publish()).resolves.toMatchObject({ created: true });
  } finally {
    db.close();
  }
});
