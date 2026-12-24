import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { zeroAddress } from "viem";
import {
  type Quote,
  NO_BLUE_MARKET,
  POLICY_HASH,
  digestQuote,
  fixedHex,
  typedQuote,
} from "../../../packages/sdk/src/index.ts";
import { compareQuotes, snapshotStale } from "./book.ts";
import { QuoteStore } from "./store.ts";

const id = (n: number) => fixedHex(`0x${n.toString(16).padStart(64, "0")}`, 32);

test("idempotent concurrent publication survives a store restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "term-book-test-"));
  try {
    const wallet = privateKeyToAccount(id(9));
    const quote: Quote = {
      maker: wallet.address,
      buy: true,
      tenor: 7776000,
      start: 100n,
      expiry: 200n,
      tick: 4300,
      maxAssets: 1000n,
      continuousFeeCap: 0,
      allowedTaker: zeroAddress,
      tradingMarketId: id(15),
      policyHash: POLICY_HASH,
      salt: id(1),
      collateralPerUnitWad: 0n,
      maxCollateral: 0n,
      revolving: false,
      lockCollateral: false,
      blueMarketId: NO_BLUE_MARKET,
    };
    const signature = await wallet.signTypedData(
      typedQuote(31337, wallet.address, quote),
    );
    const digest = digestQuote(31337, wallet.address, quote);
    const store = new QuoteStore(directory);
    const created = await Promise.all([
      store.put(digest, { quote, signature }),
      store.put(digest, { quote, signature }),
    ]);
    expect(created.sort()).toEqual([false, true]);
    expect(await new QuoteStore(directory).all()).toEqual([
      { id: digest, signed: { quote, signature } },
    ]);
    const next = { ...quote, salt: id(2) };
    const signed = {
      quote: next,
      signature: await wallet.signTypedData(
        typedQuote(31337, wallet.address, next),
      ),
    };
    const nextDigest = digestQuote(31337, wallet.address, next);
    const publication = {
      receivedAt: 1000n,
      blockNumber: 10n,
      timestamp: 500n,
    };
    await store.put(nextDigest, signed, publication);
    await store.put(nextDigest, signed, { ...publication, timestamp: 900n });
    expect(
      (await new QuoteStore(directory).all()).find(
        (row) => row.id === nextDigest,
      ),
    ).toEqual({ id: nextDigest, signed, publication });
    expect(digestQuote(1, wallet.address, quote)).not.toBe(digest);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("bids descend, asks ascend and equal prices use digest order", () => {
  for (const buy of [true, false]) {
    const rows = [
      { id: id(3), buy, unitPrice: 2n },
      { id: id(2), buy, unitPrice: 1n },
      { id: id(1), buy, unitPrice: 2n },
    ];
    expect(rows.sort(compareQuotes).map((row) => row.id)).toEqual(
      (buy ? [1, 3, 2] : [2, 1, 3]).map(id),
    );
  }
});

test("staleness uses snapshot block timestamp with an inclusive freshness window", () => {
  expect(snapshotStale(500n, 620n, 120n)).toBe(false);
  expect(snapshotStale(500n, 621n, 120n)).toBe(true);
});
