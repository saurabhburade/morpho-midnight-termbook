import { indexerHeaders, checkLocalBase } from "./indexer-headers.ts";
import type { Address, Hex } from "viem";
import { fixedHex, uint } from "../../../packages/sdk/src/index.ts";
import { executionApr } from "../../../packages/sdk/src/yield.ts";
import type { Book } from "./book.ts";

export type PositionSource = Pick<
  Book,
  "client" | "product" | "indexerUrl" | "snapshot"
> & {
  fromBlock?: bigint;
  deployment: Pick<Book["deployment"], "chainId" | "core">;
};
export type PositionFill = {
  units: bigint;
  assets: bigint;
  apr: number | null;
};

type IndexedPosition = {
  openedAt: bigint;
  lend?: PositionFill;
  borrow?: PositionFill;
};

export async function indexedPositionMetadata(
  book: PositionSource,
  wallet: Address,
  block: bigint,
  url = book.indexerUrl ?? process.env.INDEXER_URL,
) {
  const result = new Map<Hex, IndexedPosition>();
  if (!url) return result;
  await checkLocalBase(url, book.deployment.chainId, book.fromBlock, block);
  for (let offset = 0; ; offset += 1000) {
    const response = await fetch(url, {
      method: "POST",
      headers: indexerHeaders(book.deployment.chainId, url),
      body: JSON.stringify({
        query: `query Positions($chain: Int!, $product: String!, $wallet: String!, $block: numeric!, $offset: Int!) { WalletMarket(where: {chainId: {_eq: $chain}, product_id: {_eq: $product}, wallet: {_eq: $wallet}, lastBlockNumber: {_lte: $block}}, order_by: {id: asc}, limit: 1000, offset: $offset) { marketId maturity firstFillTimestamp fillCount lentUnits lentAssets borrowedUnits borrowedAssets } }`,
        variables: {
          chain: book.deployment.chainId,
          product: book.product.toLowerCase(),
          wallet: wallet.toLowerCase(),
          block: String(block),
          offset,
        },
      }),
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    const payload = (await response.json()) as {
      data?: {
        WalletMarket?: {
          marketId: string;
          firstFillTimestamp: string;
          maturity: string;
          fillCount: string;
          lentUnits: string;
          lentAssets: string;
          borrowedUnits: string;
          borrowedAssets: string;
        }[];
      };
      errors?: unknown[];
    };
    const rows = payload.data?.WalletMarket;
    if (!response.ok || payload.errors?.length || !Array.isArray(rows))
      throw new Error("Position index unavailable");
    for (const row of rows) {
      const openedAt = uint(row.firstFillTimestamp, 64);
      const metadata: IndexedPosition = { openedAt };
      if (String(row.fillCount) === "1") {
        const tenor = Number(uint(row.maturity, 64) - openedAt);
        const lent = uint(row.lentUnits, 256);
        const borrowed = uint(row.borrowedUnits, 256);
        const lentAssets = uint(row.lentAssets, 256);
        const borrowedAssets = uint(row.borrowedAssets, 256);
        metadata.lend = {
          units: lent,
          assets: lentAssets,
          apr: executionApr(lent, lentAssets, tenor),
        };
        metadata.borrow = {
          units: borrowed,
          assets: borrowedAssets,
          apr: executionApr(borrowed, borrowedAssets, tenor),
        };
      }
      result.set(fixedHex(row.marketId, 32), metadata);
    }
    if (rows.length < 1000) return result;
  }
}
