import { type Hex, createPublicClient, custom, zeroAddress } from "viem";
import { afterEach, expect, test, vi } from "vitest";
import {
  address,
  fixedHex,
  fixture,
  parseMarket,
} from "../../../packages/sdk/src/index.ts";
import { Book } from "./book.ts";
import { productChart, productHistory } from "./history.ts";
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
      supportsExactApr: true,
      product: zeroAddress,
      core: address(fixture.core),
      blue: address(fixture.blue),
      blueFactory: address(fixture.blueFactory),
      tradingMarketId: fixedHex(fixture.demoBlueMarket, 32),
      policyHash: fixedHex(fixture.demoBlueMarket, 32),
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
    tradingMarketId: book.deployment.tradingMarketId,
    policyHash: book.deployment.policyHash,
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
    { ...fill, tradingMarketId: digest },
    { ...fill, policyHash: digest },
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
    trade: fixture.demoBlueMarket,
    policyHash: fixture.demoBlueMarket,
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

test("chart uses actual principal per side, last execution per interval and holds through gaps without scanning publications", async () => {
  const book = historyBook();
  const fill = {
    digest,
    group: digest,
    marketId: digest,
    tradingMarketId: book.deployment.tradingMarketId,
    policyHash: book.deployment.policyHash,
    maker: zeroAddress,
    taker: zeroAddress,
    buy: true,
    tenor: "86400",
    units: "1001",
    buyerAssets: "1000",
    sellerAssets: "990",
    transactionHash: digest,
    blockNumber: "19",
  };
  const fills = [
    {
      ...fill,
      units: "1005",
      executionTimestamp: "651",
      maturity: "87051",
      logIndex: 0,
    },
    { ...fill, executionTimestamp: "680", maturity: "87080", logIndex: 1 },
    {
      ...fill,
      buy: false,
      executionTimestamp: "811",
      maturity: "87211",
      logIndex: 2,
    },
  ];
  vi.stubEnv("INDEXER_URL", "https://indexer.example/graphql");
  try {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ data: { Fill: fills } })),
    );
    const chart = await productChart(book, 86400, 500, 100);
    expect(chart.samples.map((row) => row.lend)).toEqual([
      0, 36.5, 36.5, 36.5, 36.5, 36.5,
    ]);
    expect(chart.samples.at(-1)?.borrow).toBeCloseTo(405.55556, 4);
    expect(chart.samples.at(-1)?.lastFillAt).toEqual({
      lend: 680,
      borrow: 811,
    });
    expect(chart.bars[0].ohlc.open).toBeCloseTo(182.5);
    expect(book.store.all).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

test("same product address uses the selected chain's Envio endpoint and credentials", async () => {
  vi.stubEnv("INDEXER_URL", "https://shared.example");
  vi.stubEnv("INDEXER_API_KEY", "shared");
  vi.stubEnv("BASE_INDEXER_API_KEY", "base-only");
  const fetch = vi
    .fn()
    .mockImplementation(async () => Response.json({ data: { Fill: [] } }));
  vi.stubGlobal("fetch", fetch);
  try {
    const original = historyBook();
    for (const [chainId, network] of [
      [8453, "base"],
      [1, "ethereum"],
    ] as const) {
      const url = `https://${network}.example`;
      const book = new Book(
        original.client,
        { ...original.deployment, network, chainId },
        original.store,
        0n,
        120n,
        url,
      );
      vi.spyOn(book, "snapshot").mockResolvedValue(await original.snapshot());
      await productChart(book, 86400, 500, 100);
      const [target, request] = fetch.mock.calls.at(-1) ?? [];
      expect(target).toBe(url);
      expect(request.headers.authorization).toBe(
        chainId === 8453 ? "Bearer base-only" : undefined,
      );
      expect(JSON.parse(request.body).variables).toMatchObject({
        chain: chainId,
        product: zeroAddress,
      });
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

test("local Base history ignores an Anvil checkpoint or unavailable index and falls back to live RPC", async () => {
  const book = historyBook();
  book.deployment.chainId = 8453;
  const rpc = vi.spyOn(book, "fills").mockResolvedValue([]);
  const url = "http://127.0.0.1:8086/v1/graphql";
  const meta = (chainId: number) =>
    Response.json({
      data: {
        _meta: [
          { chainId, isReady: true, startBlock: "0", progressBlock: "20" },
        ],
      },
    });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(meta(31337))
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce(meta(8453))
    .mockResolvedValueOnce(Response.json({ data: { Fill: [] } }));
  vi.stubGlobal("fetch", fetch);
  for (const source of ["rpc", "rpc", "envio"])
    expect((await productHistory(book, 86400, 200, url)).source).toBe(source);
  expect(rpc).toHaveBeenCalledTimes(2);
});
