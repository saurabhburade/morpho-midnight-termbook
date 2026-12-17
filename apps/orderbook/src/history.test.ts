import { type Hex, createPublicClient, custom, zeroAddress } from "viem";
import { afterEach, expect, test, vi } from "vitest";
import {
  address,
  fixedHex,
  fixture,
  parseMarket,
} from "../../../packages/sdk/src/index.ts";
import { Book } from "./book.ts";
import { productHistory } from "./history.ts";
import { QuoteStore } from "./store.ts";

afterEach(() => vi.unstubAllGlobals());
const digest = `0x${"11".repeat(32)}` as Hex;
function historyBook() {
  const client = createPublicClient({
    transport: custom({
      request: async () => {
        throw new Error("Unexpected RPC");
      },
    }),
  });
  const book = new Book(
    client,
    {
      network: "ethereum",
      chainId: 31337,
      product: zeroAddress,
      core: address(fixture.core),
      blue: address(fixture.blue),
      blueFactory: address(fixture.blueFactory),
      template: fixedHex(fixture.templateId, 32),
      market: parseMarket(fixture.market),
      wrapped: address(fixture.market.collateralParams[1].token),
      wrappedIndex: 1,
      loanDecimals: 6,
      collateralDecimals: 18,
      collateralSymbol: "WETH",
      loanSymbol: "USDC",
      tenors: [86400],
    },
    new QuoteStore("unused"),
    0n,
  );
  vi.spyOn(book, "snapshot").mockResolvedValue({
    blockNumber: 20n,
    timestamp: 1000n,
    stale: false,
  });
  vi.spyOn(book.store, "all").mockResolvedValue([]);
  return book;
}

test("history filters tenor and timestamps, sorts logs and calculates both execution rates", async () => {
  const book = historyBook();
  const fill = {
    digest,
    group: digest,
    marketId: digest,
    maker: zeroAddress,
    taker: zeroAddress,
    buy: true,
    tenor: 86400,
    maturity: 87300n,
    units: 1000000n,
    buyerAssets: 999900n,
    sellerAssets: 999800n,
    executionTimestamp: 900n,
    transactionHash: digest,
    blockNumber: 19n,
    logIndex: 0,
  };
  vi.spyOn(book, "fills").mockResolvedValue([
    { ...fill, logIndex: 1 },
    fill,
    { ...fill, tenor: 7776000 },
    { ...fill, executionTimestamp: 799n },
    { ...fill, executionTimestamp: 1001n },
  ]);
  const result = await productHistory(book, 86400, 200);
  expect(result.fills).toHaveLength(2);
  expect(result.fills.map((row) => row.logIndex)).toEqual([0, 1]);
  expect(result.fills[0].borrowApy).toBeGreaterThan(
    result.fills[0].lendApy ?? 0,
  );
  expect(result).toMatchObject({ source: "rpc", start: 800n, end: 1000n });
});

test("Envio reads are scoped to chain, product, tenor and time window without rescanning RPC logs", async () => {
  const book = historyBook();
  const fills = vi.spyOn(book, "fills");
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ data: { Fill: [] } }));
  vi.stubGlobal("fetch", fetch);
  expect(
    await productHistory(book, 86400, 200, "http://127.0.0.1:8081/v1/graphql"),
  ).toMatchObject({ source: "envio", fills: [] });
  expect(fills).not.toHaveBeenCalled();
  const variables = JSON.parse(fetch.mock.calls[0][1].body).variables;
  expect(variables).toMatchObject({
    chain: 31337,
    product: zeroAddress,
    tenor: "86400",
    from: "800",
    to: "1000",
  });
});

test("Envio query failures surface instead of silently showing a different source", async () => {
  const book = historyBook();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ errors: [{ message: "missing field" }] }),
      ),
  );
  await expect(
    productHistory(book, 86400, 200, "http://127.0.0.1:8081/v1/graphql"),
  ).rejects.toThrow("query failed");
  await expect(productHistory(book, 42, 200)).rejects.toThrow(
    "Unsupported tenor",
  );
  await expect(productHistory(book, 86400, 1)).rejects.toThrow(
    "History window",
  );
});
