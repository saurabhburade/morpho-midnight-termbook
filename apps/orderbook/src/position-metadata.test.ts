import { afterEach, expect, test, vi } from "vitest";
import type { PublicClient } from "viem";
import { Book } from "./book.ts";
import type { Deployment } from "../../../packages/sdk/src/index.ts";
import { QuoteStore } from "./store.ts";
import { indexedPositionMetadata } from "./position-metadata.ts";
const hex = (digit: string) => `0x${digit.repeat(64)}` as `0x${string}`;
const maker = `0x${"a".repeat(40)}` as const;
const taker = `0x${"b".repeat(40)}` as const;
const market = hex("1");
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
test("position opening uses authoritative first fill block for maker borrower and taker lender across reload", async () => {
  vi.stubEnv("INDEXER_URL", "");
  const client = {
    getBlock: async ({ blockNumber }: { blockNumber?: bigint } = {}) => ({
      number: blockNumber ?? 200n,
      timestamp:
        blockNumber === 100n ? 1000n : blockNumber === 101n ? 1100n : 2000n,
    }),
    readContract: async ({
      functionName,
      args,
    }: {
      functionName: string;
      args: unknown[];
    }) => {
      if (functionName === "toMarket")
        return { maturity: 9000n, collateralParams: [] };
      if (functionName === "position")
        return [0n, 0n, 0n, 0n, args[1] === maker ? 100n : 0n];
      if (functionName === "updatePositionView")
        return [args[2] === taker ? 100n : 0n, 0n];
      if (functionName === "withdrawable") return 0n;
      if (functionName === "isHealthy") return true;
      throw Error(functionName);
    },
  } as unknown as PublicClient;
  const profile = { core: maker, product: maker, wrapped: maker } as Deployment;
  const reload = (blocks = [101n, 100n]) => {
    const book = new Book(client, profile, new QuoteStore("unused"), 0n);
    vi.spyOn(book, "fills").mockResolvedValue(
      blocks.map((blockNumber) => ({
        marketId: market,
        maker,
        taker,
        buy: false,
        units: 100n,
        tenor: 365 * 86400,
        buyerAssets: 80n,
        sellerAssets: 50n,
        blockNumber,
        executionTimestamp: 1n,
      })) as Awaited<ReturnType<Book["fills"]>>,
    );
    return book;
  };
  expect(await reload().positions(taker)).toMatchObject([
    {
      side: "lend",
      openedAt: 1000,
      maturity: 9000,
      credit: 100n,
      fixedApr: null,
      principal: null,
    },
  ]);
  expect(await reload().positions(maker)).toMatchObject([
    { side: "borrow", openedAt: 1000, maturity: 9000, debt: 100n },
  ]);
  expect(await reload().positions(taker)).toMatchObject([{ openedAt: 1000 }]);
  expect(await reload([100n]).positions(taker)).toMatchObject([
    { fixedApr: 25, principal: 80n },
  ]);
  expect(await reload([100n]).positions(maker)).toMatchObject([
    { fixedApr: 100, principal: 50n },
  ]);
});
test("position query reads persisted indexed opening metadata scoped to wallet, chain and product", async () => {
  const fetcher = vi.fn(
    async (_url: string, _options: RequestInit) =>
      new Response(
        JSON.stringify({
          data: {
            WalletMarket: [
              { marketId: market, firstFillTimestamp: "123", maturity: "9000" },
            ],
          },
        }),
      ),
  );
  vi.stubGlobal("fetch", fetcher);
  const book = { deployment: { chainId: 31337 }, product: maker } as Book;
  expect(
    (
      await indexedPositionMetadata(book, taker, 200n, "http://indexer.test")
    ).get(market),
  ).toEqual({ openedAt: 123n });
  expect(
    JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string).variables,
  ).toMatchObject({
    chain: 31337,
    wallet: taker,
    product: maker,
    block: "200",
  });
});
