import { expect, test, vi } from "vitest";
import { zeroAddress, type Hex, type PublicClient } from "viem";
import {
  type Deployment,
  type SignedQuote,
  NO_BLUE_MARKET,
  WAD,
  settle,
  tickPrice,
  digestQuote,
} from "../../../packages/sdk/src/index.ts";
import { Book } from "./book.ts";
import { QuoteStore } from "./store.ts";
import { createBookServer } from "./server.ts";

const id = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const maker = "0x0000000000000000000000000000000000000001";
const taker = "0x0000000000000000000000000000000000000002";

function setup(buy = false) {
  const deployment = {
    tradingMarketId: id(15),
    policyHash: id(9),
    product: maker,
    wrappedIndex: 0,
    market: { collateralParams: [{ oracle: maker, lltv: (WAD * 8n) / 10n }] },
  } as unknown as Deployment;
  const store = new QuoteStore("unused");
  const now = BigInt(Math.floor(Date.now() / 1000));
  const signed = (tick: number, salt: number): SignedQuote => ({
    signature: "0x",
    quote: {
      maker,
      buy,
      tenor: 2592000,
      start: now - 10n,
      expiry: now + 1000n,
      tick,
      tradingMarketId: deployment.tradingMarketId,
      policyHash: deployment.policyHash,
      allowedTaker: zeroAddress,
      salt: id(salt),
      blueMarketId: NO_BLUE_MARKET,
      maxAssets: 1000000n,
      continuousFeeCap: 0,
      collateralPerUnitWad: buy ? 0n : WAD,
      maxCollateral: buy ? 0n : 1000000n,
      revolving: false,
      lockCollateral: false,
    },
  });
  // Deliberately unsorted: validation must follow price priority.
  const entries = [
    { id: id(2), signed: signed(buy ? 4300 : 4400, 2) },
    { id: id(1), signed: signed(buy ? 4400 : 4300, 1) },
    { id: id(3), signed: signed(buy ? 4200 : 4500, 3) },
  ];
  vi.spyOn(store, "active").mockResolvedValue(entries);
  vi.spyOn(store, "get").mockImplementation(
    async (digest) =>
      entries.find((entry) => entry.id === digest)?.signed ?? null,
  );
  const book = new Book(
    { readContract: async () => 10n ** 36n } as unknown as PublicClient,
    deployment,
    store,
    0n,
  );
  const snapshot = { blockNumber: 100n, timestamp: now, stale: false };
  vi.spyOn(book, "snapshot").mockResolvedValue(snapshot);
  const invalid = new Set<Hex>([id(1)]);
  const state = vi
    .spyOn(book, "state")
    .mockImplementation(async (digest, { quote }) => ({
      ...quote,
      id: digest,
      unitPrice: tickPrice(quote.tick),
      settlementFee: WAD / 10000n,
      status: invalid.has(digest) ? "currently unfillable" : "active",
      fundingStatus: invalid.has(digest)
        ? "maker allowance or balance missing"
        : null,
      estimatedUnits: invalid.has(digest) ? 0n : 1000000n,
      group: id(0),
      indicatedAprWad: 0n,
      remaining: 1000000n,
      consumed: 0n,
      fundingSource: buy ? "wallet" : "collateral",
      fundingCallback: null,
      funding: invalid.has(digest) ? 0n : 1000000n,
      collateralPosted: 0n,
      remainingCollateral: 1000000n,
      collateralUnits: 1000000n,
      availableAssets: 1000000n,
    }));
  return { book, entries, invalid, state, snapshot };
}

test("an untouched bid needs no historical log scan", async () => {
  const { book } = setup(true);
  const scan = vi.spyOn(book, "fills").mockResolvedValue([]);
  expect((await book.get(id(2)))?.fills).toEqual([]);
  expect(scan).not.toHaveBeenCalled();
});

test("bid history includes both window endpoints and stops at the snapshot even after cancellation", async () => {
  const { book, entries, state, snapshot } = setup(true);
  const bid = entries[0];
  const previous = await book.state(bid.id, bid.signed, snapshot);
  state.mockResolvedValue({
    ...previous,
    consumed: 2n ** 128n - 1n,
    status: "cancelled",
  });
  const { start, expiry, tenor } = bid.signed.quote;
  const origin = start - 800000n;
  const logs = [start, expiry].map((time, logIndex) => ({
    blockNumber: time - origin,
    transactionHash: id(33),
    logIndex,
    args: {
      digest: bid.id,
      tradingMarketId: book.deployment.tradingMarketId,
      policyHash: book.deployment.policyHash,
      maturity: time + BigInt(tenor),
      tenor,
    },
  }));
  const getLogs = vi.fn(
    async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) =>
      logs.filter(
        ({ blockNumber }) => blockNumber >= fromBlock && blockNumber <= toBlock,
      ),
  );
  Object.assign(book.client, {
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
      timestamp: origin + blockNumber,
    }),
    getLogs,
  });
  vi.mocked(book.snapshot).mockResolvedValue({
    ...snapshot,
    blockNumber: 950000n,
    timestamp: origin + 950000n,
  });
  const result = await book.get(bid.id);
  expect(result?.fills.map((fill) => fill.executionTimestamp)).toEqual([
    start,
    expiry,
  ]);
  expect(getLogs.mock.calls.length).toBeLessThanOrEqual(3);
  expect(
    getLogs.mock.calls.every(
      ([{ fromBlock, toBlock }]) =>
        fromBlock >= 0n && toBlock <= 950000n && toBlock - fromBlock < 2000n,
    ),
  ).toBe(true);
});

test("confirmation marks an unfunded ask unfillable, skips it and stops at the next available ask", async () => {
  const { book, state, snapshot } = setup();
  const result = await book.reviewFill(id(1), taker, 1000n, 1000n);
  expect(result.match?.row.id).toBe(id(2));
  expect(result.match?.units).toBe(1000n);
  expect(result.match?.assets).toBe(
    settle(false, 4400, WAD / 10000n, 1000n).buyerAssets,
  );
  expect(result.checked[0]).toMatchObject({
    status: "currently unfillable",
    fundingStatus: "maker allowance or balance missing",
  });
  expect(state.mock.calls.map(([digest]) => digest)).toEqual([id(1), id(2)]);
  expect(state.mock.calls.every((call) => call[2] === snapshot)).toBe(true);
});

test("borrow fallback preserves requested proceeds and reprices the debt", async () => {
  const { book } = setup(true);
  const result = await book.reviewFill(id(1), taker, 1000n, 990n);
  expect(result.match?.row.id).toBe(id(2));
  expect(result.match?.assets).toBeGreaterThanOrEqual(990n);
  const match = result.match;
  if (!match) throw new Error("Expected a replacement match");
  expect(
    settle(true, match.row.tick, match.row.settlementFee, match.units - 1n)
      .sellerAssets,
  ).toBeLessThan(990n);
});

test("temporary approval failure is retried on a later confirmation, not permanently cancelled", async () => {
  const { book, invalid } = setup();
  expect(
    (await book.reviewFill(id(1), taker, 1000n, 1000n)).match?.row.id,
  ).toBe(id(2));
  invalid.clear();
  expect(
    (await book.reviewFill(id(1), taker, 1000n, 1000n)).match?.row.id,
  ).toBe(id(1));
});

test("no match is returned when every quote is unfillable or too small", async () => {
  const { book, invalid } = setup();
  invalid.add(id(2));
  invalid.add(id(3));
  expect((await book.reviewFill(id(1), taker, 1000n, 1000n)).match).toBeNull();
  invalid.clear();
  expect(
    (await book.reviewFill(id(1), taker, 1000001n, 1000001n)).match,
  ).toBeNull();
});

test("RPC failures and stale snapshots fail closed without labelling other quotes invalid", async () => {
  const { book, state } = setup();
  state.mockRejectedValueOnce(new Error("RPC unavailable"));
  await expect(book.reviewFill(id(1), taker, 1000n, 1000n)).rejects.toThrow(
    "RPC unavailable",
  );
  expect(state).toHaveBeenCalledTimes(1);
  vi.mocked(book.snapshot).mockResolvedValue({
    blockNumber: 100n,
    timestamp: 100n,
    stale: true,
  });
  await expect(book.reviewFill(id(1), taker, 1000n, 1000n)).rejects.toThrow(
    "Stale order book",
  );
});

test("self, restricted, future and expired quotes are excluded before chain reads", async () => {
  const { book, entries, state, snapshot } = setup();
  entries[0].signed.quote.allowedTaker = maker;
  entries[1].signed.quote.maker = taker;
  entries[2].signed.quote.expiry = snapshot.timestamp - 1n;
  expect((await book.reviewFill(id(1), taker, 1000n, 1000n)).match).toBeNull();
  expect(state).not.toHaveBeenCalled();
  entries[2].signed.quote.expiry = snapshot.timestamp + 1000n;
  entries[2].signed.quote.start = snapshot.timestamp + 1n;
  expect((await book.reviewFill(id(1), taker, 1000n, 1000n)).match).toBeNull();
});

test("the review HTTP route returns fresh candidate states and serializes settlement amounts", async () => {
  const { book } = setup();
  const server = createBookServer(book);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("No server port");
    const params = new URLSearchParams({
      id: id(1),
      taker,
      units: "1000",
      assets: "1000",
    });
    const response = await fetch(
      `http://127.0.0.1:${address.port}/fill-review?${params}`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      checked: [{ status: "currently unfillable" }, { status: "active" }],
      match: { row: { id: id(2) }, units: "1000" },
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("locked quotes read escrow instead of wallet balance and approval", async () => {
  const { book, entries, state, snapshot } = setup();
  state.mockRestore();
  const q = { ...entries[0].signed.quote, lockCollateral: true };
  let escrow = 10000n;
  let cancelled = false;
  let remaining = q.maxAssets;
  const read = vi.fn(
    async (call: { functionName: string; blockNumber: bigint }) => {
      expect(call.blockNumber).toBe(snapshot.blockNumber);
      if (call.functionName === "quoteStatus")
        return [id(2), id(0), 0n, remaining, cancelled, 0n];
      if (call.functionName === "isAuthorized") return true;
      if (call.functionName === "collateralEscrow") return escrow;
      if (call.functionName === "credit") return 0n;
      throw new Error(`Unexpected wallet read: ${call.functionName}`);
    },
  );
  Object.assign(book.client, {
    readContract: read,
    simulateContract: async () => ({
      result: {
        marketId: id(7),
        maturity: snapshot.timestamp + BigInt(q.tenor),
        settlementFee: 0n,
        continuousFee: 0,
        tickSpacing: 4,
        initialized: true,
      },
    }),
  });
  const funded = await book.state(
    id(2),
    { quote: q, signature: "0x" },
    snapshot,
  );
  expect(funded).toMatchObject({
    status: "active",
    fundingSource: "escrow",
    funding: 10000n,
    estimatedUnits: 10000n,
  });
  escrow = 0n;
  const empty = await book.state(
    id(2),
    { quote: q, signature: "0x" },
    snapshot,
  );
  expect(empty).toMatchObject({
    status: "currently unfillable",
    fundingStatus: "quote collateral escrow missing",
    estimatedUnits: 0n,
  });
  cancelled = true;
  expect(
    await book.state(id(2), { quote: q, signature: "0x" }, snapshot),
  ).toMatchObject({ status: "cancelled", fundingStatus: null });
  cancelled = false;
  remaining = 0n;
  expect(
    await book.state(id(2), { quote: q, signature: "0x" }, snapshot),
  ).toMatchObject({ status: "exhausted", fundingStatus: null });
  remaining = q.maxAssets;
  expect(
    await book.state(
      id(2),
      { quote: { ...q, expiry: snapshot.timestamp - 1n }, signature: "0x" },
      snapshot,
    ),
  ).toMatchObject({ status: "expired", fundingStatus: null });
});

test("publication requires full quote escrow, independently of wallet approval", async () => {
  const { book, entries } = setup();
  book.deployment.chainId = 1;
  const q = { ...entries[0].signed.quote, lockCollateral: true };
  const digest = digestQuote(1, book.product, q);
  const put = vi.spyOn(book.store, "put").mockResolvedValue(true);
  let escrow = q.maxCollateral - 1n;
  Object.assign(book.client, {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "validateQuote") return digest;
      if (functionName === "quoteStatus")
        return [digest, id(0), 0n, q.maxAssets, false, 0n];
      if (functionName === "collateralEscrow") return escrow;
      throw new Error(`Unexpected read: ${functionName}`);
    },
  });
  const signed = { quote: q, signature: "0x" as Hex };
  await expect(book.publish(signed)).rejects.toThrow("fully funded in escrow");
  expect(put).not.toHaveBeenCalled();
  escrow = q.maxCollateral;
  await expect(book.publish(signed)).resolves.toEqual({
    id: digest,
    created: true,
  });
  expect(put).toHaveBeenCalledOnce();
});

test("temporary funding failure leaves the quote available for later recovery", async () => {
  const { book, invalid } = setup();
  expect(
    (await book.reviewFill(id(1), taker, 1000n, 1000n)).match?.row.id,
  ).toBe(id(2));
  expect(await book.store.get(id(1))).not.toBeNull();
  invalid.delete(id(1));
  expect(
    (await book.reviewFill(id(1), taker, 1000n, 1000n)).match?.row.id,
  ).toBe(id(1));
});
