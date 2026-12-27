import { createPublicClient, http } from "viem";
import { previewMarketTerms } from "../../../packages/sdk/src/chain.ts";
import { address, fixedHex, uint } from "../../../packages/sdk/src/quote.ts";
import type { Book } from "./market";

// Older fork gateways serve the book without the selected market's tick grid.
export async function forkBookPricing(
  response: Response,
  url: URL,
  signal: AbortSignal,
) {
  const book = (await response.clone().json()) as Book & {
    chainId: number;
    product: string;
    tradingMarketId: string;
    tenor: number;
  };
  if (
    book.tickSpacing !== undefined ||
    book.chainId !== 31337 ||
    book.snapshot?.stale !== false ||
    book.tenor !== Number(url.searchParams.get("tenor"))
  )
    return;

  const client = createPublicClient({
    transport: http(new URL("/dev/rpc", url).href, {
      retryCount: 0,
      timeout: 5000,
      fetchOptions: { signal, cache: "no-store", redirect: "error" },
    }),
  });
  const { tickSpacing } = await previewMarketTerms(
    client,
    address(book.product),
    fixedHex(book.tradingMarketId, 32),
    Number(uint(book.tenor, 32)),
    uint(book.snapshot.timestamp, 64),
    uint(book.snapshot.blockNumber, 64),
  );
  if (tickSpacing > 0) return { ...book, tickSpacing };
}
