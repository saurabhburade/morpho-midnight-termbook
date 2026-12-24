# Ethereum and Base POC deployment

**A contract address is optional for browsing.** The default [chain configuration](../packages/sdk/chains.json) enables public markets and Morpho wallet positions on Base (8453) and Ethereum (1). Each chain can independently add one verified rolling-tenor TermProduct. Only configured products serve signed quotes and product fill charts. Ordinary hosted builds default to read-only. The local Base launcher explicitly enables wallet actions. The API has no signing key, relayer, faucet or broadcast route.

## Local Base mainnet

The [Base deployment transaction](https://basescan.org/tx/0xc738ac28979032f69c8f85cef7ea8112353106de42790083b49282b705d29b49) created TermProduct `0x818950783F5E8135Eab848a695518763c24e9625` in block **74577535**. Use that address for both the quote server and Envio. The resolver is internal. Ethereum has no product configured.

1. From the project root, use the pinned toolchain and `pnpm install --frozen-lockfile`. Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in the private root `.env`. Stop other writers against that database. The local app occupies ports 8080 and 5173.
2. For local Envio, start Docker Desktop with images `postgres:18.3` and `hasura/graphql-engine:v2.43.0` available. In one terminal run `pnpm indexer:base`. It runs `config.local.yaml` against Base with the SDK's product and creation block. The [isolated Compose project](../apps/indexer/compose.base.yaml) uses Postgres on loopback port 5446 and Hasura on 8086. Preserve the generated private credentials in `.data/envio-base-v4/` alongside the dedicated Docker volume. Envio reports sync progress on port 9896. Wait for readiness. Restart with the same command to resume indexing.
3. In another terminal run `pnpm dev:base` (also `pnpm dev`). Open [Base](http://127.0.0.1:5173/?chainId=8453). The launcher starts a single loopback API, builds the production browser app and proxies `/api` to it. It inherits no fork RPC gateway, test wallet or shared indexer URL. The API cannot sign or broadcast. The browser offers wallet-confirmed actions on Base. Stop both commands with Ctrl+C before restarting. The dedicated database containers retain their data.
4. Check [deployments](http://127.0.0.1:5173/api/deployments?chainId=8453) and test both books using the URLs below. The API uses a configured HTTPS BASE_INDEXER_URL in preference to the local index. Without either, it reads Base logs from the deployment block. A failed local history query, wrong chain or start block, or a local index more than 60 blocks behind triggers the RPC history path. Large scans can hit public provider limits. Use a dedicated RPC or hosted index for sustained operation. Empty charts start at zero until the first execution. Wallet discovery uses Morpho, then the product index if available.

For a disposable Anvil demo use `pnpm dev:fork` separately. Keep its Postgres and Hasura stack separate. Never run a reset command against an existing non-fork database.

## Base wallet controls

**Real funds, unaudited contract.** Only the user’s wallet signs and submits. The local launcher builds into ignored `apps/web/.data/base-ui` with `VITE_BASE_TRADING=1`, independently of normal builds. Restart the launcher after edits and refresh the tab. Ethereum is available for browsing and portfolio reads. It has no local trading product. Use the network selector to change views. Switching the wallet to Base is a separate user action.

1. Set the **public** Reown project ID in root `WALLETCONNECT_PROJECT_ID` before starting. Use **Connect wallet** to open Reown AppKit and choose WalletConnect for a QR code or a supported mobile wallet. With no project ID, the app offers an injected browser wallet. The ID is bundled as public metadata. Binance Wallet compatibility depends on the wallet supporting Base and v4 typed messages. The contract checks EOA signatures.
2. Verify chain 8453, the account, pair, amount, expiry and [product](https://basescan.org/address/0x818950783F5E8135Eab848a695518763c24e9625). Choose a 30, 90 or 180 day rolling tenor. Market takes a signed order when liquidity exists. Limit creates a quote. **Match orders** appears for crossing signed orders. The caller pays gas. There is no automatic live matcher.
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
    "address": "0x818950783F5E8135Eab848a695518763c24e9625",
    "fromBlock": 74577535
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

Delisting removes the book from new publications and product charts. Existing signed quotes remain executable until cancelled, exhausted or expired. Retain the database and product configuration so remaining commitments still reserve funds. Wallet discovery includes delisted markets. Public previews remain separate. The optional Blue funding ID can differ from the signed trading ID if the loan token matches.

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

For the currently deployed Base product, set **Indexer Directory** to `./apps/indexer`, leave **Config File** at its default `config.yaml`, and set **Git Release Branch** to `main`. Existing setups using `config.base.cloud.yaml` can keep that filename. The Cloud config follows Base chain `8453` from the v4 creation block `74577535` for `0x818950783F5E8135Eab848a695518763c24e9625`. Use the Development plan if its limits fit your deployment. [Envio Cloud deployment setup](https://docs.envio.dev/docs/HyperIndex/hosted-service-deployment)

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

From the repository root with the pinned toolchain, run these checks. The smoke script also accepts the two Turso settings in a private root `.env` via `node --env-file=.env scripts/test-turso.mjs`.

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
4. For quotes, also list the bare ID under the correct network in [chains.json](../packages/sdk/chains.json) and restart or rebuild the API with a verified deployment. An API-only book stays out of the picker. A UI-only entry offers a public preview. Editing display metadata cannot enable trading, cancel orders or modify onchain terms.

Token prices, available Blue liquidity in loan tokens and reference Midnight prices load separately for configured markets. The picker preserves file order and starts with all configured entries visible. The optional Midnight filter shows product books and pairs with active reference markets. Missing images use text initials.

### Build and check the hosted app

Use the [web environment example](../apps/web/.env.example) for public build values. With a separate Fly backend, set `VITE_BOOK_URL` to the Fly HTTPS origin at build time, without an API path. Leave it unset when the frontend serves `/api` from the same origin, as the local Vite proxy does. To enable Reown AppKit for wallet connections, set the public `VITE_WALLETCONNECT_PROJECT_ID` and allow the frontend origin in Reown. Keep API keys and Turso credentials on the server.

Vercel uses the configuration in the project's Root Directory. Keep **Include source files outside of the Root Directory** enabled when using `apps/web` because the build imports shared code from the workspace.

| Vercel Root Directory | Configuration                            | Build command    | Output directory |
| --------------------- | ---------------------------------------- | ---------------- | ---------------- |
| Repository root       | [`vercel.json`](../vercel.json)          | `pnpm build:web` | `apps/web/dist`  |
| `apps/web`            | [`vercel.json`](../apps/web/vercel.json) | `pnpm run build` | `dist`           |

For other static hosts, build with the pinned versions and serve `apps/web/dist` with fallback to `index.html` for market and portfolio routes. Set `WEB_ORIGIN` on Fly to the corresponding frontend origin. Preview domains require their own configuration.

```sh
export API="https://$APP.fly.dev"
VITE_BOOK_URL="$API" pnpm build:web
curl -fsS "$API/health"
curl -fsS "$API/chains"
curl -fsS "$API/deployments?includeChains=1"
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

Switch networks in the header. Check /?chainId=1 and /?chainId=8453, /portfolio?chainId=1 and /<blue-id>?chainId=8453. The selected chain scopes the catalog, portfolio and product. Confirm the read-only ticket, book and chart on the mapped market. UI entries without a compatible book retain public previews. The picker does not call the Blue catalog. Product charts query only TermProduct fills for the selected trading ID and signed tenor across rolling maturities. Window and interval are independent of tenor. The backend uses units and buyer assets for bids or seller assets for asks, returns the last simple APR per side and bucket, and holds it through gaps with the last execution time. The initial line is zero until a fill. There is a 2,000-interval cap and a 10,000-fill scan boundary. Shorten the window on overflow. Omitting interval preserves the raw history API with APYs and publications. Without INDEXER_URL the local fork uses RPC logs.

Connect a browser wallet and compare supported markets in My positions and Portfolio with [Morpho Midnight wallet positions](https://docs.morpho.org/api/midnight/positions/list-positions/). The hosted response includes source, scope and positions. It follows cursors, includes matured, unlisted and collateral-only positions, and sorts by creation time descending. If Morpho fails on a product chain, the product-only view uses Envio WalletMarket discovery and first product fill time, then reads current Midnight balances at a pinned block. Native market balances may include other activity. The UI verifies the full native market ID and reads current Midnight balances before allowing compatible actions. Portfolio shows Midnight positions that match a supported market and Morpho Blue balances used to fund quotes. If both providers fail or no product fallback exists, the API returns an error. Fork positions retain RPC discovery and the existing array response.
