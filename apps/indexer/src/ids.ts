export const productId = (product: string) => product.toLowerCase();

export const quoteId = (product: string, digest: string) =>
  `${productId(product)}:${digest.toLowerCase()}`;

export const marketId = (product: string, market: string) =>
  `${productId(product)}:${market.toLowerCase()}`;

export const walletMarketId = (
  product: string,
  market: string,
  wallet: string,
) => `${marketId(product, market)}:${wallet.toLowerCase()}`;

export const fillId = (product: string, hash: string, logIndex: number) =>
  `${productId(product)}:${hash.toLowerCase()}:${logIndex}`;
