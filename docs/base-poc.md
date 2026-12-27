# Ethereum and Base deployment

**A contract address is optional for browsing.** The default [chain configuration](../packages/sdk/chains.json) enables API reads for public markets and Morpho wallet positions on Base (8453) and Ethereum (1). Each chain can independently add one verified rolling-tenor TermProduct. Only configured products serve signed quotes and product fill charts. Both local and hosted builds enable wallet actions for the verified Base product. Other markets show public data. The API has no signing key, relayer, faucet or broadcast route.

## Local Base mainnet

The [Base deployment transaction](https://basescan.org/tx/0xec6b337eae9b867bfea0020adb18b2f0b0d55db442e08894741ddab595f59f1a) created TermProduct `0xa5D28dABE32e72E2136E5693719197E41958b5fE` in block **75789337**. Use that address for both the quote server and Envio. The same transaction created the immutable [MarketResolver](https://basescan.org/address/0x9906a88d4F11Bd15Dc49960be4512fE834C38b7A). Send product calls to TermProduct. Ethereum has no product configured.

1. From the project root, use the pinned toolchain and `pnpm install --frozen-lockfile`. Copy the [order-book example](../apps/orderbook/.env.example) to `apps/orderbook/.env` and set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` there. Stop other writers against that database. The local app occupies ports 8080 and 5173.
2. For local Envio, start Docker Desktop with images `postgres:18.3` and `hasura/graphql-engine:v2.43.0` available. In one terminal run `pnpm indexer:base`. It runs `config.local.yaml` against Base with the SDK's product and creation block. The [isolated Compose project](../apps/indexer/compose.base.yaml) uses Postgres on loopback port 5446 and Hasura on 8086. Keep the generated credentials and Docker volume together. The original scope uses `.data/envio-base-v4/`. New scopes use `.data/envio-base-<lowercase product address>/` with a separate Compose project. Envio reports sync progress on port 9896. Wait for readiness. Restart with the same command to resume indexing.
3. In another terminal run `pnpm dev:base` (also `pnpm dev`). Open [Base](http://127.0.0.1:5173/?chainId=8453). The launcher starts a loopback quote API and a Next.js development server that proxies `/api` to it. The Base API cannot sign or broadcast. The browser offers wallet-confirmed actions on Base. Stop both commands with Ctrl+C before restarting. The dedicated database containers retain their data.
4. Check [deployments](http://127.0.0.1:5173/api/deployments?chainId=8453) and test both books using the URLs below. Set the optional HTTPS `BASE_INDEXER_URL` in `apps/orderbook/.env` to use a synced Envio Base deployment in preference to the local index. Without either, it reads Base logs from the deployment block. A failed local history query, wrong chain or start block, or a local index more than 60 blocks behind triggers the RPC history path. Large scans can hit public provider limits. Use a dedicated RPC or hosted index for sustained operation. Empty charts start at zero until the first execution. Wallet discovery uses Morpho, then the product index if available.

Use `pnpm start` to build the web app and serve it with `next start` on the same ports. For backend settings, `pnpm dev:base`, `pnpm start` and `pnpm book` prefer the shell environment, then `apps/orderbook/.env`, then the root `.env` for existing setups. The local Base frontend uses the loopback API. It passes the public Reown ID through to the browser and keeps backend settings in the server process.

### Add Ethereum Anvil to the network picker

With an Ethereum archive RPC configured, start the fork gateway in a separate terminal with `FORK_API_ONLY=1 FORK_API_PORT=8081 pnpm dev:fork`. Start the app with `ETHEREUM_FORK_API_URL=http://127.0.0.1:8081 pnpm start` or use `pnpm dev` for live reloads. You can also use the gateway URL printed by an already running Ethereum fork. The app opens on [Base mainnet](http://127.0.0.1:5173/?chainId=8453) and the network picker switches to [Ethereum Anvil](http://127.0.0.1:5173/?chainId=31337).

The frontend proxy routes quote-book requests by deployment or signing chain ID. Base (`8453`) uses the Base API and its configured indexer. Ethereum Anvil (`31337`) uses the local fork gateway for quotes, fills, history and test-wallet RPC. The two networks use separate wallet sessions.

For a disposable Anvil demo use `pnpm dev:fork` separately. Keep its Postgres and Hasura stack separate. Never run a reset command against an existing non-fork database.

## Exact APR rollout

The original Base product (`BASE_TICK_PRODUCT`) only supports native ticks. The active deployment supports APR limits and programmatic full fills on Base. Both require zero settlement and continuous fees. A change in either fee stops APR execution. Native tick quotes remain supported.

Before switching products, run `pnpm test:fork:base`, `pnpm test:fork` and `pnpm check`. Verify the new product, immutable resolver, core, callback factory, tenors, runtime hash and `supportsExactApr()` on Base. Coordinate the SDK address and creation block, backend overrides, Envio config and frontend address, runtime hash and block pins. Keep `BASE_TICK_PRODUCT` as the original address for legacy reads. Wallet actions stay pinned until the new deployment is verified.

After a direct creation transaction has three confirmations, run `node scripts/activate-base.mjs TX_HASH` from the repository root with the same Foundry build. It checks the creation data, deployed code, dependency addresses, both markets, tenors and fees against two Base endpoints. Add `--apply` to record the verified address, creation block, transaction and runtime hashes in `packages/sdk/chains.json` and synchronize the Base Envio profiles. The script only reads the chain. Override settings take precedence on hosted servers.

Stop the previous local API, indexer and its Compose project before reusing the ports. Preserve volumes. Start `pnpm indexer:base`, wait for sync, then start `pnpm dev:base` and confirm both `/deployments` rows advertise `supportsExactApr`. Check all three tenors in each book.

Preserve access to the old product for cancellations, refunds and remaining funding commitments. Drain or cancel outstanding quotes before reusing their funding. A new product requires fresh authorizations and signatures. Existing positions remain on Midnight. APR limits emit the usual aggregate `Filled` event. The indexer records programmatic `ExactAprFilled` events in `ExactAprFill` and updates wallet and market totals. These events have no signed trading market ID, so quote-book charts only include `Filled` events.

## Base wallet controls

**Real funds, unaudited contract.** Only the user’s wallet signs and submits. Base trading appears when the API reports a compatible deployment of the pinned v4 product. The public web app shows Base markets and portfolio data. Switching the wallet to Base is a separate user action.

1. For Reown AppKit, copy the [web example](../apps/web/.env.example) to `apps/web/.env.local` and set the public `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` before starting. The Base launcher checks the shell first, then the web files with `.env.local` ahead of `.env`, then the legacy root `WALLETCONNECT_PROJECT_ID`. Use **Connect wallet** to open Reown AppKit and choose WalletConnect for a QR code or a supported mobile wallet. With no project ID, the app offers an injected browser wallet. The ID is bundled as public metadata. Binance Wallet compatibility depends on the wallet supporting Base and v4 typed messages. The contract checks EOA signatures.
2. Verify chain 8453, the account, pair, amount, expiry and [product](https://basescan.org/address/0xa5D28dABE32e72E2136E5693719197E41958b5fE). Choose a 30, 90 or 180 day rolling tenor. Market takes a signed order when liquidity exists. Limit creates a quote. **Match orders** appears for crossing signed orders. The caller pays gas. There is no automatic live matcher.
3. Review every wallet request. The app checks product runtime and SDK deployment pins, simulates each transaction with the selected account, and checks the v4 digest and returned signature. A simulation cannot guarantee settlement. A quote signature permits later fills through expiry. Token approvals include reserved amounts for other quotes sharing the spender. Midnight authorization covers the entire product and persists. Revocation leaves signatures and token allowances intact, so cancel outstanding signatures before reauthorizing.
4. For lending, Wallet deposits funds into the selected Morpho Blue market before quote signing. Choose the Blue funding source to use an existing deposit. Ordinary redemption never restores principal on a revolving bid. Borrow asks can use wallet collateral or lock it in escrow before signing. Each confirmed setup step survives a later failure. Check receipts before retrying, especially if a request times out or a transaction is replaced.
5. Use **My quotes** to cancel published quotes, recover unused escrow on cancellation, and withdraw unused Blue funds from closed quotes. The browser saves callback salts and quote terms locally, scoped by chain, product, market and account. Preserve that browser profile and origin if publication fails. Any confirmed collateral lock still holds the funds in escrow. See the [contract escrow refund rules](architecture.md#optional-collateral-escrow). Repayment, collateral changes and redemption use fresh native balances. External positions that do not match every supported risk parameter stay read-only.

The browser checks public Base RPCs independently of the server. If chain checks, fresh blocks or contract reads fail, stop and refresh. The live book retries every 15 seconds and has a manual refresh button. No live signing or broadcast belongs in automated verification.

## 1. Configure the server

Copy the [Fly backend example](../.env.fly.example) to the private `.env.fly` file. Set `WEB_ORIGIN` to the exact HTTPS frontend origin without a path or trailing slash. The configured Base quote book also needs `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. For public market and wallet browsing only, set `BOOK_PUBLIC_ONLY=1` and omit both Turso settings.

The bundled chain configuration supplies the Base product address, creation block and public read RPCs. Fly can serve the Base book and read its fill history through RPC with those defaults. An archive RPC is useful if a public provider limits historical log scans. Envio is optional. [Connect Fly to Envio](#2-envio-cloud-for-enabled-products)

Start locally with the pinned toolchain and `BOOK_MODE=hosted node --env-file=.env.fly apps/orderbook/src/server.ts`. The container already sets hosted mode and listens on port 8080 on all interfaces. Outside Docker the default is loopback. Stop local writers before Fly starts against the same database.

Edit `packages/sdk/chains.json` to reorder or remove networks. The first entry is the default. The server accepts only these two canonical network and chain ID pairs, once each. Set BOOK_CHAINS_FILE to point at a separate server-side JSON file if needed. The Docker image includes the default file. Changing bundled JSON requires rebuilding the image. Environment-only changes take effect on restart.

Each RPC list accepts literal public HTTPS URLs and environment references in preference order. Leave private endpoints, credentials and access tokens in server secrets. The two environment references take priority over the public defaults, https://mainnet.base.org and https://base-rpc.publicnode.com for Base and https://ethereum-rpc.publicnode.com for Ethereum. These defaults apply to regular reads. Forks still require configured archive providers.

```json
{
  "network": "base",
  "chainId": 8453,
  "rpcUrls": [
    { "env": "BASE_READ_RPC_URL" },
    { "env": "BASE_READ_RPC_FALLBACK_URL" },
    "https://mainnet.base.org",
    "https://base-rpc.publicnode.com"
  ],
  "archiveRpcUrls": [
    { "env": "BASE_ARCHIVE_RPC_URL" },
    { "env": "BASE_ARCHIVE_RPC_FALLBACK_URL" }
  ],
  "indexerUrl": { "env": "BASE_INDEXER_URL" },
  "product": {
    "address": "0xa5D28dABE32e72E2136E5693719197E41958b5fE",
    "fromBlock": 75789337
  },
  "blueMarketIds": [
    "0x8793cf302b8ffd655ab97bd1c695dbd967807e8367a65cb2f4edaf1380ba1bda",
    "0x9103c3b4e834476c9a62ea009ba2c884ee42e94e6e314a26f04d312434191836"
  ]
}
```

- Missing environment references are skipped. The same URL syntax works for indexerUrl. Public catalog and wallet REST requests do not need an RPC.
- Hosted head reads try normal RPCs first. Log queries and explicit block reads prefer archive RPCs. Each path then tries the other list. Each provider must return the expected eth_chainId before reading. Failed probes, missing results and transport errors advance to the next URL. Contract reverts stop the read. No wallet writes use this transport.
- Fork tests, the demo and dev fork select the first archive RPC passing the existing pinned chain, block, code and market checks. Anvil and Forge use that single upstream for the run. Restart if it fails mid-run. Existing ETHEREUM_ARCHIVE_RPC_URL and BASE_ARCHIVE_RPC_URL settings still work.
- The existing file-backed book, CLI deployment profiles and local wallet gates stay available with BOOK_MODE unset. Legacy BOOK_MODE=base uses the original unprefixed PRODUCT_ADDRESS, PRODUCT_FROM_BLOCK, BLUE_MARKET_ID, READ_RPC_URL and INDEXER_URL settings. The hosted image also recognizes that legacy layout if only the unprefixed product address is supplied and BOOK_CHAINS_FILE is unset. Remove that address when migrating.

### Enable a product

Base already has a verified v4 deployment. For a new network deploy one v4 `TermProduct(core, [2592000, 7776000, 15552000], blueFactory)` per chain for the default 30, 90 and 180 day tenors. Verify the chain-specific core and factory against the matching network fixture. Record the contract address and receipt block. Use a fresh v4 store scope and reindex the new Filled ABI from that block. Old signatures stay bound to the old deployment. Manage prior orders, cancellation and escrow on that deployment and existing positions on their native core.

Edit only the network’s `blueMarketIds` array to change server listings. The frontend list is independent. Use bare 32-byte Blue IDs from that chain. Restart the server or rebuild the bundled image and refresh the browser. An empty list serves no books. Each listed ID resolves onchain into the loan token, collateral, oracle and LLTV. Review oracle quality, asset behavior and the [liquidation policy](architecture.md) before listing. Anyone can still use compatible IDs directly onchain. No per-pair registration or admin transaction is needed.

Delisting removes the book from new publications and product charts. Existing signed quotes remain executable until cancelled, exhausted or expired. Retain the database and product configuration so remaining commitments still reserve funds. Wallet discovery includes delisted markets. The optional Blue funding ID can differ from the signed trading ID if the loan token matches.

Use the following settings with the prefix BASE_ or ETHEREUM_. Nonempty product environment settings override the corresponding JSON fields. A null or omitted product address keeps that chain public. To disable a product, clear both its environment override and JSON address. A zero address or an incomplete configured product fails startup. Both products may have the same address or Blue ID across chains.

| Setting suffix     | JSON field        | Required value                                                                               |
| ------------------ | ----------------- | -------------------------------------------------------------------------------------------- |
| PRODUCT_ADDRESS    | product.address   | Actual current-domain TermProduct contract on that chain                                     |
| PRODUCT_FROM_BLOCK | product.fromBlock | Positive creation block from the deployment receipt                                          |
| READ_RPC_URL       | rpcUrls           | At least one working normal RPC. Supply archive providers for historical reads if necessary. |
| INDEXER_URL        | indexerUrl        | Envio GraphQL endpoint for that deployment or a shared INDEXER_URL                           |
| INDEXER_API_KEY    | Server only       | Optional chain-specific Bearer credential                                                    |

Set shared TURSO_DATABASE_URL and TURSO_AUTH_TOKEN for any enabled product. Use a database-specific read/write token. The server verifies the chain ID, core and factory bytecode, product interface, v4 policy, resolved terms for each listed Blue market and database initialization before listening. Verify the exact creation block and Envio sync externally. The signed trading ID, policy hash and rolling Midnight market ID are distinct.

## 2. Envio Cloud for enabled products

For the currently deployed Base product, set **Indexer Directory** to `./apps/indexer`, leave **Config File** at its default `config.yaml`, and set **Git Release Branch** to `main`. Existing setups using `config.base.cloud.yaml` can keep that filename. The Cloud config follows Base chain `8453` from the v4 creation block `75789337` for `0xa5D28dABE32e72E2136E5693719197E41958b5fE`. Use the Development plan if its limits fit your deployment. [Envio Cloud deployment setup](https://docs.envio.dev/docs/HyperIndex/hosted-service-deployment)

| Config file                               | Envio Cloud settings                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `config.yaml` or `config.base.cloud.yaml` | Base v4 deployment. Both files use the same fixed deployment settings and need no dashboard variables.                         |
| `config.base.yaml`                        | Configurable Base indexer. Set `ENVIO_BASE_PRODUCT_ADDRESS` and `ENVIO_BASE_FROM_BLOCK` together for a different Base product. |
| `config.ethereum.yaml`                    | Once an Ethereum product exists, set `ENVIO_ETHEREUM_PRODUCT_ADDRESS` and `ENVIO_ETHEREUM_FROM_BLOCK`.                         |
| `config.multichain.yaml`                  | Ethereum settings plus the Base defaults or paired overrides.                                                                  |

Run `pnpm --filter @term/indexer check:base` from the repository root before deploying the indexer. Each Cloud config uses HyperSync for historical and live event ingestion and enables reorg rollback. Envio Cloud provides HyperSync access. Match the product address and creation block configured on Fly.

To use Envio for Base history, set `BASE_INDEXER_URL` on Fly to the deployed HTTPS GraphQL endpoint. Add `BASE_INDEXER_API_KEY` only if the endpoint requires a Bearer key. A multichain endpoint can use a shared `INDEXER_URL` and, if protected, `INDEXER_API_KEY`. The API scopes reads by chain and lowercase product ID. Without a configured indexer, history uses RPC logs and wallet discovery uses the Morpho API. Configured hosted indexer errors surface in history requests. The dedicated local Base indexer falls back to RPC when unavailable, out of date, or scoped to the wrong chain or deployment block. For shared local Hasura, use `INDEXER_ADMIN_SECRET` if required. [Envio GraphQL endpoint access](https://docs.envio.dev/docs/HyperIndex/envio-cloud-secure-endpoint)

The [free plan](https://docs.envio.dev/docs/HyperIndex/hosted-service-billing) has a maximum 30-day lifetime and fair-use limits. Plan to reindex from the creation block and refresh the configured endpoint when replacing it. An empty result before sync completes is inconclusive. Check indexed height and a known Filled log in the explorer before trusting a chart. Verify the selected chainId, lowercase product_id, tradingMarketId, policyHash, signed tenor in seconds, executionTimestamp and the two executed asset amounts.

## 3. Test persistence and deploy the API

From the repository root with the pinned toolchain, run these checks. To test the local order-book settings instead of the Fly preset, run `node --env-file=apps/orderbook/.env scripts/test-turso.mjs`.

```sh
pnpm install --frozen-lockfile
pnpm check
# Only when a product is enabled
node --env-file=.env.fly scripts/test-turso.mjs
docker build -t midnight-book .
```

The smoke script runs SELECT 1, then uses a unique scope inside a write transaction. It checks duplicate handling, reload, archive and restore and rolls the transaction back, including any schema creation. HTTP 401 means authentication failed. Check that the token belongs to this database. Real server startup initializes the table and index durably.

The following commands provision or change infrastructure and may incur charges. Run them only when ready. Remove unused lines from .env.fly before import and never import the general development .env. Choose a unique app name or use your existing dedicated app and skip creation.

```sh
export APP=your-chosen-app-name
fly apps create "$APP"
fly secrets import --stage -a "$APP" < .env.fly
fly deploy -a "$APP" --ha=false
fly machine list -a "$APP"
fly checks list -a "$APP"
```

Confirm exactly one running Machine before accepting publications. The [Fly configuration](https://fly.io/docs/reference/configuration/) starts with one shared CPU and 512 MB in Frankfurt, keeps autostop off and uses immediate updates. Adjust the region for the database primary and monitor memory and RPC usage. Expect downtime during replacements. Do not use overlapping releases, replicas, background writers or parallel Node workers. A Fly volume is unnecessary.

The database key is chain/product/v4/policyHash/tradingMarketId plus digest. Payloads preserve integer strings and original publication clocks. The active cache holds up to 2,000 signed rows for five seconds and invalidates on mutation. Larger books bypass it. The API rechecks chain status, cancellation, funding and fill reviews. Wallet locks cover chain, token and maker across spenders. Blue locks cover chain, Blue, factory, maker and salt across products and tenors. These locks exist only inside one process. Database uniqueness alone cannot serialize competing budgets. Coordinate all writers before scaling. Archival follows chain time, preserves lookup and replay, and restores unexpired rows on restart or clock rollback. History and Blue discovery can still scan archived records. Monitor long histories, provider limits and RPC costs. Add request throttling before opening the POC to broad traffic. CORS only limits browsers.

## 4. Publish the frontend

### Configure the frontend market list

1. Copy one object in [apps/web/src/config/markets.ts](../apps/web/src/config/markets.ts). Use a unique `chainId` and Blue `id` combination. Place it in the desired order. The first entry per network is its home page.
2. Verify the network’s public `blue` contract address. Read `idToMarketParams(id)` there and copy both token addresses, `oracle`, `irm` and the integer `lltvWad` string. An LLTV of 86% is `"860000000000000000"`. Verify ERC-20 symbols and decimals on the same chain. Add an HTTPS `iconUrl` for each asset from Morpho CDN or the Trust Wallet assets repository. Use consistent metadata for repeated tokens. Keep secrets out of this browser bundle.
3. Run `pnpm exec vitest run apps/web/src/market-catalog.test.ts apps/web/src/morpho-api.test.ts`, `pnpm typecheck` and `pnpm build:web`. Publish the rebuilt frontend for production changes. Check `/<blue-id>?chainId=<chain-id>` and the picker. Removing the object disables that UI link and leaves the wallet portfolio intact.
4. For quotes, also list the bare ID under the correct network in [chains.json](../packages/sdk/chains.json) and restart or rebuild the API with a verified deployment. An API-only book stays out of the picker. A UI-only entry shows public market data. Editing display metadata cannot enable trading, cancel orders or modify onchain terms.

Token prices, available Blue liquidity in loan tokens and reference Midnight prices load separately for configured markets. The picker preserves file order and starts with all configured entries visible. The optional Midnight filter shows product books and pairs with active reference markets. Missing images use text initials.

### Build and check the hosted app

In Vercel, set **Root Directory** to `apps/web` and **Framework Preset** to **Next.js**. Enable **Include source files outside of the Root Directory** for workspace imports. Clear any old build command and output directory overrides so Vercel uses `pnpm run build` and the Next.js output. The app serves the portfolio and market routes directly.

Set `BOOK_URL` in Vercel to the Fly HTTPS origin without an API path. Next.js uses it on the server for same-origin `/api` requests. On Fly, set `WEB_ORIGIN` to the exact Vercel frontend origin to allow browser-originated quote submissions and GraphQL requests. The proxy forwards the browser's origin to Fly. If enabling Reown AppKit, set `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` in Vercel and allow the frontend origin in Reown. Keep Turso and Envio credentials on Fly. See the [web environment example](../apps/web/.env.example).

For a self-hosted Node.js frontend, run `pnpm build:web` and start the app with `BOOK_URL` set at runtime.

```sh
export API="https://$APP.fly.dev"
BOOK_URL="$API" pnpm --filter @midnight/web start
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:3000/api/deployments?includeChains=1
```

Health checks process liveness after initialization. Set WALLET to a public address and test either chain. Set TENOR to a supported tenor in seconds from deployments for the product checks. /deployments returns one row per listed book. Set TRADE to the selected tradingMarketId. Multiple configured chains require a matching chainId or deployment selector for positions, book, quote, reservation and history routes. Conflicting selectors return 400. Product routes on public-only chains return 404.

```sh
export CHAIN=8453  # or 1
curl -fsS "$API/positions?chainId=$CHAIN&wallet=$WALLET"
curl -fsS "$API/deployments?chainId=$CHAIN"
# Only with a verified product
curl -fsS "$API/book?chainId=$CHAIN&tradingMarketId=$TRADE&tenor=$TENOR"
curl -fsS "$API/history?chainId=$CHAIN&tradingMarketId=$TRADE&tenor=$TENOR&window=86400&interval=300"
```

Open the network selector in the header and confirm it lists Base. Check `/`, `/portfolio` and `/<blue-id>?chainId=8453`. The public catalog, portfolio and product are scoped to Base. Older home and portfolio links with `?chainId=1` also open Base. Confirm the live order ticket, book and chart on the verified Base market. Markets without a compatible deployment show public data and omit the ticket. The picker does not call the Blue catalog. Product charts query only TermProduct fills for the selected trading ID and signed tenor across rolling maturities. Window and interval are independent of tenor. The backend uses units and buyer assets for bids or seller assets for asks, returns the last simple APR per side and bucket, and holds it through gaps with the last execution time. The initial line is zero until a fill. There is a 2,000-interval cap and a 10,000-fill scan boundary. Shorten the window on overflow. Omitting interval preserves the raw history API with APYs and publications. Without INDEXER_URL the local fork uses RPC logs.

Connect a browser wallet and compare supported markets in My positions and Portfolio with [Morpho Midnight wallet positions](https://docs.morpho.org/api/midnight/positions/list-positions/). The hosted response includes source, scope and positions. It follows cursors, includes matured, unlisted and collateral-only positions, and sorts by creation time descending. If Morpho fails on a product chain, the product-only view uses Envio WalletMarket discovery and first product fill time, then reads current Midnight balances at a pinned block. Native market balances may include other activity. The UI verifies the full native market ID and reads current Midnight balances before allowing compatible actions. Portfolio shows Midnight positions that match a supported market and Morpho Blue balances used to fund quotes. If both providers fail or no product fallback exists, the API returns an error. Fork positions retain RPC discovery and the existing array response.
