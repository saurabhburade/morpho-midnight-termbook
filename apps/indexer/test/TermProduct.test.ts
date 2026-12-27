import { executionApy as sdkApy } from "../../../packages/sdk/src/yield.ts";
import { executionApy } from "../src/yield.ts";
import { readFileSync } from "node:fs";
import { type EvmEvent, createTestIndexer } from "envio";
import { expect, test } from "vitest";
import { productAbi } from "../../../packages/sdk/src/abi.generated.ts";
import {
  fillId,
  marketId,
  productId,
  quoteId,
  walletMarketId,
} from "../src/ids.ts";

const product = "0x0000000000000000000000000000000000000001";
const otherProduct = "0x0000000000000000000000000000000000000002";
const maker = "0x000000000000000000000000000000000000000a";
const taker = "0x000000000000000000000000000000000000000b";
const hash = (byte: string) => `0x${byte.repeat(64)}` as `0x${string}`;
const digest = hash("1");
const nativeMarket = hash("2");
const transactionHash = hash("3");
const timestamp = 1_800_000_000;
const tenor = 90n * 86_400n;

function filled(
  overrides: Partial<EvmEvent<"TermProduct", "Filled">["params"]> = {},
) {
  return {
    contract: "TermProduct" as const,
    event: "Filled" as const,
    srcAddress: product,
    block: { number: 10, timestamp, hash: hash("4") },
    transaction: { hash: transactionHash },
    logIndex: 0,
    params: {
      digest,
      group: hash("5"),
      tradingMarketId: hash("a"),
      policyHash: hash("b"),
      marketId: nativeMarket,
      maker,
      taker,
      buy: true,
      tenor,
      maturity: BigInt(timestamp) + tenor,
      units: 1_000_000n,
      buyerAssets: 990_000n,
      sellerAssets: 980_000n,
      ...overrides,
    },
  };
}

test("the indexed event ABI matches the contract SDK", () => {
  const abi = JSON.parse(
    readFileSync(new URL("../abis/TermProduct.json", import.meta.url), "utf8"),
  );
  expect(abi).toEqual(
    productAbi.filter(
      (item) =>
        item.type === "event" &&
        (item.name === "Filled" || item.name === "ExactAprFilled"),
    ),
  );
});

test("indexes a lend bid with exact amounts, execution metadata and wallet discovery", async () => {
  const indexer = createTestIndexer();
  await indexer.process({ chains: { 31337: { simulate: [filled()] } } });
  expect(
    await indexer.Fill.getOrThrow(fillId(product, transactionHash, 0)),
  ).toMatchObject({
    chainId: 31337,
    product_id: product,
    quote_id: quoteId(product, digest),
    market_id: marketId(product, nativeMarket),
    lender: maker,
    borrower: taker,
    units: 1_000_000n,
    buyerAssets: 990_000n,
    sellerAssets: 980_000n,
    executionTimestamp: BigInt(timestamp),
    blockNumber: 10n,
    blockHash: hash("4"),
    transactionHash,
    logIndex: 0,
  });
  expect(await indexer.Product.getOrThrow(product)).toMatchObject({
    fillCount: 1n,
  });
  expect(
    await indexer.QuoteActivity.getOrThrow(quoteId(product, digest)),
  ).toMatchObject({
    tradingMarketId: hash("a"),
    policyHash: hash("b"),
    totalUnits: 1_000_000n,
    totalBuyerAssets: 990_000n,
    totalSellerAssets: 980_000n,
  });
  const execution = await indexer.Fill.getOrThrow(
    fillId(product, transactionHash, 0),
  );
  expect(execution.lendApy).toBeCloseTo(
    ((1_000_000 / 990_000) ** (365 / 90) - 1) * 100,
    8,
  );
  expect(execution.borrowApy).toBeCloseTo(
    ((1_000_000 / 980_000) ** (365 / 90) - 1) * 100,
    8,
  );
  expect(
    await indexer.WalletMarket.getOrThrow(
      walletMarketId(product, nativeMarket, maker),
    ),
  ).toMatchObject({
    wallet: maker,
    lentUnits: 1_000_000n,
    borrowedUnits: 0n,
    lentAssets: 990_000n,
    borrowedAssets: 0n,
    fillCount: 1n,
  });
  expect(
    await indexer.WalletMarket.getOrThrow(
      walletMarketId(product, nativeMarket, taker),
    ),
  ).toMatchObject({
    wallet: taker,
    borrowedUnits: 1_000_000n,
    borrowedAssets: 980_000n,
    lentUnits: 0n,
  });
});

test("aggregates one quote across rolling maturities and resumes across batches", async () => {
  const indexer = createTestIndexer();
  await indexer.process({ chains: { 31337: { simulate: [filled()] } } });
  const later = {
    ...filled({
      marketId: hash("6"),
      maturity: BigInt(timestamp + 86_400) + tenor,
      units: 2_000_000n,
      buyerAssets: 1_980_000n,
      sellerAssets: 1_960_000n,
    }),
    block: { number: 11, timestamp: timestamp + 86_400, hash: hash("7") },
    transaction: { hash: hash("8") },
  };
  await indexer.process({ chains: { 31337: { simulate: [later] } } });
  expect(
    await indexer.QuoteActivity.getOrThrow(quoteId(product, digest)),
  ).toMatchObject({
    fillCount: 2n,
    totalUnits: 3_000_000n,
    totalMakerAssets: 2_970_000n,
    firstFillTimestamp: BigInt(timestamp),
    lastFillTimestamp: BigInt(timestamp + 86_400),
  });
  expect(await indexer.Product.getOrThrow(product)).toMatchObject({
    fillCount: 2n,
    lastBlockNumber: 11n,
  });
  const markets = await indexer.MaturityMarket.getAll();
  expect(markets).toHaveLength(2);
  expect(markets.map((market) => market.fillCount)).toEqual([1n, 1n]);
  expect(
    await indexer.WalletMarket.getWhere({ wallet: { _eq: maker } }),
  ).toHaveLength(2);
});

test("borrow asks reverse the wallet roles and consume seller assets with no precision loss", async () => {
  const indexer = createTestIndexer();
  const units = 2n ** 100n;
  await indexer.process({
    chains: {
      31337: {
        simulate: [
          filled({
            buy: false,
            units,
            buyerAssets: units - 1n,
            sellerAssets: units - 2n,
          }),
        ],
      },
    },
  });
  expect(await indexer.Fill.getAll()).toMatchObject([
    { lender: taker, borrower: maker, units },
  ]);
  expect(
    await indexer.QuoteActivity.getOrThrow(quoteId(product, digest)),
  ).toMatchObject({ totalMakerAssets: units - 2n });
  expect(
    await indexer.WalletMarket.getOrThrow(
      walletMarketId(product, nativeMarket, maker),
    ),
  ).toMatchObject({ borrowedUnits: units, borrowedAssets: units - 2n });
});

test("separates products, chains and multiple fill logs in one transaction", async () => {
  const indexer = createTestIndexer();
  await indexer.process({
    chains: {
      31337: {
        simulate: [
          filled(),
          { ...filled(), logIndex: 1 },
          { ...filled(), srcAddress: otherProduct, logIndex: 2 },
        ],
      },
      31338: { simulate: [filled()] },
    },
  });
  expect(await indexer.Fill.getAll()).toHaveLength(4);
  expect(
    await indexer.Product.getWhere({ chainId: { _eq: 31337 } }),
  ).toMatchObject([
    { id: product, fillCount: 2n },
    { id: otherProduct, fillCount: 1n },
  ]);
  expect(
    await indexer.Product.getWhere({ chainId: { _eq: 31338 } }),
  ).toMatchObject([{ id: product, fillCount: 1n }]);
});

test("replayed fill ids do not increment aggregates", async () => {
  const indexer = createTestIndexer();
  // Simulate an already persisted event without relying on the test harness's
  // block-progress guard to deduplicate it before the handler runs.
  indexer.Fill.set({
    id: fillId(product, transactionHash, 0),
    chainId: 31337,
    product_id: product,
    quote_id: quoteId(product, digest),
    market_id: marketId(product, nativeMarket),
    ...filled().params,
    lender: maker,
    borrower: taker,
    blockNumber: 10n,
    executionTimestamp: BigInt(timestamp),
    blockHash: hash("4"),
    lendApy: undefined,
    borrowApy: undefined,
    transactionHash,
    logIndex: 0,
  });
  await indexer.process({ chains: { 31337: { simulate: [filled()] } } });
  expect(await indexer.Fill.getAll()).toHaveLength(1);
  expect(await indexer.Product.getAll()).toHaveLength(0);
  expect(await indexer.WalletMarket.getAll()).toHaveLength(0);
});

test("a wallet can have both lending and borrowing history in the same market", async () => {
  const indexer = createTestIndexer();
  await indexer.process({
    chains: {
      31337: {
        simulate: [
          filled(),
          { ...filled({ buy: false, digest: hash("9") }), logIndex: 1 },
        ],
      },
    },
  });
  expect(
    await indexer.WalletMarket.getOrThrow(
      walletMarketId(product, nativeMarket, maker),
    ),
  ).toMatchObject({
    fillCount: 2n,
    lentUnits: 1_000_000n,
    borrowedUnits: 1_000_000n,
  });
});

test("different rolling tenors can converge on one maturity market", async () => {
  const indexer = createTestIndexer();
  const shorterTenor = 30n * 86_400n;
  await indexer.process({ chains: { 31337: { simulate: [filled()] } } });
  await indexer.process({
    chains: {
      31337: {
        simulate: [
          {
            ...filled({ tenor: shorterTenor, digest: hash("a") }),
            block: {
              number: 11,
              timestamp: timestamp + Number(tenor - shorterTenor),
              hash: hash("7"),
            },
            transaction: { hash: hash("8") },
          },
        ],
      },
    },
  });
  expect(await indexer.MaturityMarket.getAll()).toMatchObject([
    {
      fillCount: 2n,
      maturity: BigInt(timestamp) + tenor,
      tenors: [tenor, shorterTenor],
    },
  ]);
});

test("self fills update one wallet row with both roles without doubling its fill count", async () => {
  const indexer = createTestIndexer();
  await indexer.process({
    chains: { 31337: { simulate: [filled({ taker: maker })] } },
  });
  expect(await indexer.WalletMarket.getAll()).toMatchObject([
    { fillCount: 1n, lentUnits: 1_000_000n, borrowedUnits: 1_000_000n },
  ]);
});

test("entity ids normalize case consistently", () => {
  expect(productId(product.toUpperCase())).toBe(product);
  expect(quoteId(product, hash("a").toUpperCase())).toBe(
    quoteId(product, hash("a")),
  );
});

test("borrow-ask execution indexes block opening time and maturity for maker borrower and taker lender", async () => {
  const indexer = createTestIndexer();
  const maturity = BigInt(timestamp) + tenor + 100n;
  await indexer.process({
    chains: { 31337: { simulate: [filled({ buy: false, maturity })] } },
  });
  const later = {
    ...filled({ buy: false, maturity, digest: hash("a") }),
    block: { number: 11, timestamp: timestamp + 60, hash: hash("7") },
    transaction: { hash: hash("8") },
  };
  await indexer.process({ chains: { 31337: { simulate: [later] } } });
  expect(
    await indexer.WalletMarket.getOrThrow(
      walletMarketId(product, nativeMarket, maker),
    ),
  ).toMatchObject({
    borrowedUnits: 2000000n,
    firstFillTimestamp: BigInt(timestamp),
    lastFillTimestamp: BigInt(timestamp + 60),
    maturity,
  });
  expect(
    await indexer.WalletMarket.getOrThrow(
      walletMarketId(product, nativeMarket, taker),
    ),
  ).toMatchObject({
    lentUnits: 2000000n,
    firstFillTimestamp: BigInt(timestamp),
    lastFillTimestamp: BigInt(timestamp + 60),
    maturity,
  });
});

test("standalone Envio APY matches SDK execution math", () => {
  for (const assets of [0n, 1n, 98765432101234567890n, 2n ** 120n]) {
    for (const days of [14, 30, 90, 180])
      expect(executionApy(10n ** 20n, assets, days * 86400)).toEqual(
        sdkApy(10n ** 20n, assets, days * 86400),
      );
  }
});

test("programmatic APR fills update wallets and market totals without fabricating order-book quotes", async () => {
  const indexer = createTestIndexer();
  const entry = filled();
  const exact = {
    ...entry,
    event: "ExactAprFilled" as const,
    logIndex: 1,
    params: {
      digest: hash("c"),
      marketId: nativeMarket,
      lender: maker,
      borrower: taker,
      principal: 100000000n,
      maturityAmount: 101972603n,
      maturity: entry.params.maturity,
    },
  };
  await indexer.process({ chains: { 31337: { simulate: [entry, exact] } } });
  const id = fillId(product, transactionHash, 1);
  expect(await indexer.ExactAprFill.getOrThrow(id)).toMatchObject({
    tenor,
    principal: 100000000n,
    maturityAmount: 101972603n,
  });
  expect(await indexer.Fill.get(id)).toBeUndefined();
  expect(
    await indexer.QuoteActivity.get(quoteId(product, exact.params.digest)),
  ).toBeUndefined();
  expect(await indexer.Product.getOrThrow(product)).toMatchObject({
    fillCount: 2n,
  });
  expect(
    await indexer.MaturityMarket.getOrThrow(marketId(product, nativeMarket)),
  ).toMatchObject({ totalUnits: 102972603n, fillCount: 2n });
  expect(
    await indexer.WalletMarket.getOrThrow(
      walletMarketId(product, nativeMarket, maker),
    ),
  ).toMatchObject({ lentAssets: 100990000n, fillCount: 2n });
  expect(
    await indexer.WalletMarket.getOrThrow(
      walletMarketId(product, nativeMarket, taker),
    ),
  ).toMatchObject({ borrowedAssets: 100980000n, fillCount: 2n });
});
