# TermProduct indexer

An Envio HyperIndex 3 app for `TermProduct.Filled` and `TermProduct.ExactAprFilled` events. Envio supplies Postgres storage, checkpoint recovery, reorg rollback and a Hasura GraphQL API. Handlers write only Envio entities so derived activity rolls back with its source events.

## Base mainnet

Run `pnpm indexer:base` from the repository root to sync the deployed Base product with a dedicated local Postgres and Hasura stack. The launcher reads the product address and creation block from `packages/sdk/chains.json`. [Local Base runbook](../../docs/base-poc.md#local-base-mainnet)

## Run locally on Anvil

Use the repository's Node and pnpm versions. Start Docker Desktop and copy the [local Anvil environment example](.env.example) to `apps/indexer/.env`.

```sh
cp apps/indexer/.env.example apps/indexer/.env
```

Set `ENVIO_PRODUCT_ADDRESS`, `ENVIO_RPC_URL`, `ENVIO_CHAIN_ID` and `ENVIO_PRODUCT_FROM_BLOCK` in that file to a deployed **TermProduct**. The native Midnight core address is a different contract.

For the existing web fork, run `pnpm dev:fork` and copy the four settings printed on its `Indexer:` line into `apps/indexer/.env`. This is a direct RPC for the isolated Anvil process; it changes when the fork restarts. Restarting that disposable chain may also require a fresh indexer database.

```sh
pnpm indexer:dev
```

With the example environment, Hasura is at <http://localhost:8081> and GraphQL at <http://localhost:8081/v1/graphql>. The local Hasura admin secret is `testing`. Port 8081 avoids the quote book's port 8080. Metrics and health checks use Envio's default port 9898.

`pnpm indexer:dev` uses `config.local.yaml` by default. This config syncs over RPC without a HyperSync token. Set `ENVIO_CONFIG` in the shell or in `apps/indexer/.env`, or pass `--config <file>`, to select another config. Stop the indexer with Ctrl+C. Rerunning resumes its checkpoint. Envio's `stop` and `dev -r` commands delete indexed data, so use them only when you intend to reset it. Envio local containers are shared across projects.

## Deploy the Base indexer to Envio Cloud

In the Envio dashboard, set **Indexer Directory** to `./apps/indexer` and **Git Release Branch** to `main`. Leave **Config File** at the default `config.yaml`. Existing deployments can continue using the identical `config.base.cloud.yaml`. The indexer pins `envio` to `3.20.0` in its own `package.json`. The runtime imports, schema and event ABI live under `apps/indexer`, which can be installed independently with Envio Cloud's pnpm `10.32.0`. [Envio Cloud deployment requirements](https://docs.envio.dev/docs/HyperIndex/hosted-service-deployment)

The Cloud config indexes `TermProduct.Filled` and `TermProduct.ExactAprFilled` on chain `8453` from block `75789337` at `0xa5D28dABE32e72E2136E5693719197E41958b5fE`. It backfills and follows the Base head with HyperSync, with reorg rollback enabled. Envio Cloud supplies HyperSync access and this config needs no dashboard variables. For a configurable Base indexer, use `config.base.yaml` and set `ENVIO_BASE_PRODUCT_ADDRESS` and `ENVIO_BASE_FROM_BLOCK` together to change the product. Set `ENVIO_API_TOKEN` in the indexer environment when running HyperSync locally or self-hosting. [Envio data sources and tokens](https://docs.envio.dev/docs/HyperIndex/hypersync)

From the repository root, run `pnpm --filter @term/indexer check:base` to generate types for the deployable config and typecheck the runtime handlers. Run `pnpm indexer:check` for that check and the offline handler suite. See the [deployment runbook](../../docs/base-poc.md#2-envio-cloud-for-enabled-products) for wiring the GraphQL endpoint into the quote book.

## Ethereum and Base

Once an Ethereum `TermProduct` is deployed, use `config.ethereum.yaml` for an Ethereum-only indexer or `config.multichain.yaml` for both chains. Set `ENVIO_ETHEREUM_PRODUCT_ADDRESS` and `ENVIO_ETHEREUM_FROM_BLOCK` to the Ethereum deployment. For a local two-chain indexer, set the following in `apps/indexer/.env`:

```dotenv
ENVIO_CONFIG=config.multichain.yaml
ENVIO_ETHEREUM_PRODUCT_ADDRESS=0xYourEthereumTermProduct
ENVIO_ETHEREUM_FROM_BLOCK=12345678
ENVIO_BASE_PRODUCT_ADDRESS=0xYourBaseTermProduct
ENVIO_BASE_FROM_BLOCK=12345678
ENVIO_API_TOKEN=your-hypersync-token
HASURA_EXTERNAL_PORT=8081
```

Replace the example values with actual deployments and their creation blocks. Run `pnpm indexer:dev` as above. This config uses HyperSync on both networks. In Envio Cloud, the same project directory can use `config.multichain.yaml` with the Ethereum deployment variables and the Base defaults or overrides.

Both configs enable reorg rollback with a 200-block depth. HyperSync supplies atomic block/log data; custom RPC sources have weaker reorg detection guarantees. See [Envio's reorg documentation](https://docs.envio.dev/docs/HyperIndex/reorgs-support).

## Data model

| Entity           | Meaning                                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `Fill`           | One execution log with digest, group, market ID, parties, side, tenor, maturity, raw amounts and transaction/block metadata. |
| `ExactAprFill`   | Programmatic full fill with principal, maturity amount and parties. Included in product, wallet and maturity totals.         |
| `Product`        | Execution count and timestamps across markets. Volumes require asset scoping.                                                |
| `QuoteActivity`  | Cumulative fills and maker-side assets consumed across all maturities of a quote.                                            |
| `MaturityMarket` | Cumulative activity for a market, including all rolling tenors observed at its maturity.                                     |
| `WalletMarket`   | Wallet market discovery with cumulative lending and borrowing activity.                                                      |

Every entity is per chain (`disable_default_cross_chain: true`). Envio adds `chainId` to the API and storage key. IDs also contain the lowercase product address, so two products on one chain remain distinct. Addresses and hashes are lowercase throughout. `Fill` IDs contain product address, transaction hash and log index. Other IDs are `product:digest`, `product:marketId` and `product:marketId:wallet`.

All amounts and timestamps use `BigInt`; assets remain in raw loan-token units. For a lend bid (`buy=true`), the maker is the lender and maker usage is `buyerAssets`. For a borrow ask, the maker is the borrower and usage is `sellerAssets`.

These entities describe **historical execution**, not current debt, credit, collateral, remaining quote capacity or cancellation status. These handlers do not track cancellations. Read those values through the SDK/core as the quote book already does. Signed quote caps, prices and funding mode are not present in `Filled` and are not inferred.

The quote book reads product RPC logs by default. For a standalone book started with `pnpm book`, set `INDEXER_URL` to the local Anvil indexer's GraphQL endpoint in `apps/orderbook/.env` and set `INDEXER_ADMIN_SECRET` if required by Hasura. The bundled `pnpm dev:fork` launcher accepts those settings from its shell environment. The local Base launcher can also use its dedicated indexer and falls back to RPC when that index is unavailable or out of date. Hosted Envio endpoints use the optional Fly settings in the [deployment runbook](../../docs/base-poc.md#2-envio-cloud-for-enabled-products).

`Fill.lendApy` and `Fill.borrowApy` store compounded annualized rates in percent from the executed amounts. The quote book also stores offchain publication metadata: server receipt time, observed chain timestamp and block number. It exposes that metadata as `publications` alongside the timestamped fills; these are distinct clocks on a simulated Anvil history.

Programmatic fills have no trading market ID or shared order-book group. They stay separate from `QuoteActivity` and the chart.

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

Use `Fill` for the trading market ID and policy hash. The quote history query orders logs by block and log index.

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
    tradingMarketId
    policyHash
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

This verifies that `config.yaml` and `config.base.cloud.yaml` match, generates types for the default Cloud config and typechecks the runtime handlers. It then generates types from `config.test.yaml`, typechecks handlers and tests, and runs real handlers through Envio's in-process test indexer. It needs no Docker, RPC or token. Tests cover bid/ask roles, large integer amounts, partial fills across maturities, same-maturity different tenors, multiple logs per transaction, chain/product isolation, replay deduplication and ABI drift.

The normal root `pnpm test` / `pnpm check` also includes these checks. Test types are isolated from the root SDK/web compiler and from runtime handler typechecking. After changing chains or events, run `pnpm indexer:codegen --config <file>` with the intended config under `apps/indexer`, then run `pnpm --filter @term/indexer typecheck`. Plain Envio commands default to the Base Cloud `config.yaml` when you leave the config selection unset. Use `--config config.local.yaml` to generate types for the local RPC config. For Base Cloud, `pnpm --filter @term/indexer check:base` runs codegen and runtime typechecking.
