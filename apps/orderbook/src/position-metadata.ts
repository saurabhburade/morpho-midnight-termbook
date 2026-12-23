import type { Address, Hex } from "viem";
import { fixedHex, uint } from "../../../packages/sdk/src/index.ts";
import type { Book } from "./book.ts";

export async function indexedPositionOpenings(
  book: Book,
  wallet: Address,
  block: bigint,
  url = process.env.INDEXER_URL,
) {
  const result = new Map<Hex, bigint>();
  if (!url) return result;
  for (let offset = 0; ; offset += 1000) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(process.env.INDEXER_ADMIN_SECRET
          ? { "x-hasura-admin-secret": process.env.INDEXER_ADMIN_SECRET }
          : {}),
      },
      body: JSON.stringify({
        query: `query Positions($chain: Int!, $product: String!, $wallet: String!, $block: numeric!, $offset: Int!) { WalletMarket(where: {chainId: {_eq: $chain}, product_id: {_eq: $product}, wallet: {_eq: $wallet}, lastBlockNumber: {_lte: $block}}, order_by: {id: asc}, limit: 1000, offset: $offset) { marketId maturity firstFillTimestamp } }`,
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
        }[];
      };
      errors?: unknown[];
    };
    const rows = payload.data?.WalletMarket;
    if (!response.ok || payload.errors?.length || !Array.isArray(rows))
      throw new Error("Position index unavailable");
    for (const row of rows)
      result.set(fixedHex(row.marketId, 32), uint(row.firstFillTimestamp, 64));
    if (rows.length < 1000) return result;
  }
}
