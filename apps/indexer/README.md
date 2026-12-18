# TermProduct indexer

An Envio HyperIndex 3 app for `TermProduct.Filled` events. Envio supplies Postgres storage, checkpoint recovery, reorg rollback and a Hasura GraphQL API. Handlers write only Envio entities so derived activity rolls back with its source events.

## Run locally

Use the repository's Node and pnpm versions. Start Docker Desktop, then:

```sh
cp apps/indexer/.env.example apps/indexer/.env
```

Set `ENVIO_PRODUCT_ADDRESS`, `ENVIO_RPC_URL`, `ENVIO_CHAIN_ID` and `ENVIO_PRODUCT_FROM_BLOCK` in that file to a deployed **TermProduct**. The native Midnight core address is a different contract.

For the existing web fork, run `pnpm dev:fork` and copy the four settings printed on its `Indexer:` line into `apps/indexer/.env`. This is a direct RPC for the isolated Anvil process; it changes when the fork restarts. Restarting that disposable chain may also require a fresh indexer database.

```sh
pnpm indexer:dev
```

With the example environment, Hasura is at <http://localhost:8081> and GraphQL at <http://localhost:8081/v1/graphql>. The local Hasura admin secret is `testing`. Port 8081 avoids the quote book's port 8080. Metrics and health checks use Envio's default port 9898.

The default config uses RPC as its sync source and needs no HyperSync token. Stop the indexer with Ctrl+C; rerunning resumes its checkpoint. Envio's `stop` and `dev -r` commands delete indexed data, so use them only when you intend to reset it. Envio local containers are shared across projects.

## Ethereum and Base

Set the following in `apps/indexer/.env`:

```dotenv
ENVIO_CONFIG=config.multichain.yaml
ENVIO_ETHEREUM_PRODUCT_ADDRESS=0xYourEthereumTermProduct
ENVIO_ETHEREUM_FROM_BLOCK=12345678
ENVIO_BASE_PRODUCT_ADDRESS=0xYourBaseTermProduct
ENVIO_BASE_FROM_BLOCK=12345678
ENVIO_API_TOKEN=your-hypersync-token
HASURA_EXTERNAL_PORT=8081
```

Replace the example values with actual deployments and their creation blocks. Run `pnpm indexer:dev` as above. This config uses HyperSync on both networks. Envio Cloud can use `apps/indexer` as its project directory with `config.multichain.yaml`; configure the same deployment variables there. No deployment addresses are assumed by this repository.

Both configs enable reorg rollback with a 200-block depth. HyperSync supplies atomic block/log data; custom RPC sources have weaker reorg detection guarantees. See [Envio's reorg documentation](https://docs.envio.dev/docs/HyperIndex/reorgs-support).

## Data model

| Entity           | Meaning                                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `Fill`           | One execution log with digest, group, market ID, parties, side, tenor, maturity, raw amounts and transaction/block metadata. |
| `Product`        | Cumulative execution counts and volumes for one product.                                                                     |
| `QuoteActivity`  | Cumulative fills and maker-side assets consumed across all maturities of a quote.                                            |
| `MaturityMarket` | Cumulative activity for a market, including all rolling tenors observed at its maturity.                                     |
| `WalletMarket`   | Wallet market discovery with cumulative lending and borrowing activity.                                                      |

Every entity is per chain (`disable_default_cross_chain: true`). Envio adds `chainId` to the API and storage key. IDs also contain the lowercase product address, so two products on one chain remain distinct. Addresses and hashes are lowercase throughout. `Fill` IDs contain product address, transaction hash and log index. Other IDs are `product:digest`, `product:marketId` and `product:marketId:wallet`.

All amounts and timestamps use `BigInt`; assets remain in raw loan-token units. For a lend bid (`buy=true`), the maker is the lender and maker usage is `buyerAssets`. For a borrow ask, the maker is the borrower and usage is `sellerAssets`.

These entities describe **historical execution**, not current debt, credit, collateral, remaining quote capacity or cancellation status. TermProduct does not emit a cancellation event. Read those values through the SDK/core as the quote book already does. Signed quote caps, prices and funding mode are not present in `Filled` and are not inferred.

The quote book's `/history?deployment=...&tenor=...&window=...` endpoint and fork chart use these executions. Set `INDEXER_URL` in the repository's root `.env` to this indexer's GraphQL endpoint, and `INDEXER_ADMIN_SECRET` if it requires one. Without that setting, the endpoint reads the product's RPC logs directly, so the local chart also works without Docker. An indexer error is surfaced rather than silently switching sources.

`Fill.lendApy` and `Fill.borrowApy` store compounded annualized rates in percent from the executed amounts. The quote book also stores offchain publication metadata: server receipt time, observed chain timestamp and block number. It exposes that metadata as `publications` alongside the timestamped fills; these are distinct clocks on a simulated Anvil history.

The chart's lend series uses filled lend bids (`buy=true`, buyer assets); its borrow series uses filled borrow asks (`buy=false`, seller assets). Each interval uses the last executed rate for that side. It starts at 0% before the first observed fill in the window, then holds the previous rate flat until another fill changes it. The tooltip shows the actual last fill time for each side. Unfilled quotes are excluded from the yield chart. Legacy quote files without publication metadata remain readable and have no invented publication timestamp.

## Query examples

Send queries with the `x-hasura-admin-secret: testing` header to the local GraphQL endpoint. Pass lowercase addresses and hashes as variables. Always filter by chain and product.

Wallet market discovery:

```graphql
query WalletMarkets(
  $chainId: Int!
  $product: String!
  $wallet: String!
  $offset: Int!
) {
  WalletMarket(
    where: {
      chainId: { _eq: $chainId }
      product_id: { _eq: $product }
      wallet: { _eq: $wallet }
    }
    order_by: [{ lastFillTimestamp: desc }, { id: asc }]
    limit: 100
    offset: $offset
  ) {
    marketId
    maturity
    lentUnits
    borrowedUnits
    lastBlockNumber
  }
}
```

Quote fill history, with deterministic ordering within a block:

```graphql
query QuoteFills(
  $chainId: Int!
  $product: String!
  $digest: String!
  $offset: Int!
) {
  Fill(
    where: {
      chainId: { _eq: $chainId }
      product_id: { _eq: $product }
      digest: { _eq: $digest }
    }
    order_by: [{ blockNumber: asc }, { logIndex: asc }]
    limit: 100
    offset: $offset
  ) {
    marketId
    maturity
    tenor
    units
    buyerAssets
    sellerAssets
    executionTimestamp
    transactionHash
    logIndex
  }
}
```

## Verification

```sh
pnpm indexer:check
```

This generates types from `config.test.yaml`, typechecks handlers and tests, and runs real handlers through Envio's in-process test indexer. It needs no Docker, RPC or token. Tests cover bid/ask roles, large integer amounts, partial fills across maturities, same-maturity different tenors, multiple logs per transaction, chain/product isolation, replay deduplication and ABI drift.

The normal root `pnpm test` / `pnpm check` also includes these checks. Test types are isolated from the root SDK/web compiler and from runtime handler typechecking. After changing chains or events in a runtime config, run `pnpm indexer:codegen` followed by `pnpm --filter @term/indexer typecheck`; `envio dev` also runs codegen and runtime typechecking.
