import chains from "../packages/sdk/chains.json" with { type: "json" };
import { BASE_TICK_PRODUCT } from "../packages/sdk/src/quote.ts";

// Keep the original volume available for rollback. A replacement product
// starts with its own checkpoint and credentials on the same loopback ports.
const product = chains.find((chain) => chain.chainId === 8453)?.product;
const suffix =
  product?.address?.toLowerCase() === BASE_TICK_PRODUCT.toLowerCase()
    ? "v4"
    : product?.address?.toLowerCase();
export const baseIndexerDirectory = `.data/envio-base-${suffix}`;
export const baseIndexerProject = `midnight-base-${suffix}`;
