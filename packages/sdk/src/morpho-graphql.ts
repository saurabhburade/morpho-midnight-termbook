export const MORPHO_GRAPHQL_CACHE_MS = 5 * 60_000;

export const BLUE_MARKETS_QUERY = `query BlueMarkets($chain: Int!, $skip: Int!) {
  markets(first: 500, skip: $skip, where: {chainId_in: [$chain], listed: true}) {
    pageInfo { countTotal }
    items {
      marketId listed lltv
      loanAsset { address symbol name decimals price {usd} }
      collateralAsset { address symbol name decimals price {usd} }
      state { liquidityAssetsUsd collateralAssetsUsd }
    }
  }
}`;
