# Morpho Midnight Rolling-Tenor Lending

A fixed-rate lending order book built on Morpho Midnight. Lenders sign bids and borrowers sign asks offchain. Each fill opens a native Midnight position that matures at the fill timestamp plus the signed tenor. The verified Ethereum and Base configurations use USDC as the loan asset.

Configure Ethereum and Base in [packages/sdk/chains.json](packages/sdk/chains.json). Public catalogs and wallet positions work before product deployment.

[Deploy the read-only POC with Fly, Turso and a static frontend](docs/base-poc.md)

## Problem

When a quote targets a calendar maturity, a later fill gives the parties a shorter loan. A rolling-tenor quote keeps the duration fixed. Two fills of a 90-day quote on different days each run for 90 days, with separate maturity markets and one shared quote budget.

## Intended users

- **Lenders** posting fixed-rate USDC bids or filling borrow asks.
- **Borrowers** posting collateral-backed asks or accepting a bid for a chosen duration.
- **Builders** integrating signed quotes, native positions, or multichain quote discovery.

## Technology stack

| Layer              | Technology                                                     |
| ------------------ | -------------------------------------------------------------- |
| Settlement         | Morpho Midnight on Ethereum and Base, Solidity 0.8.34, Foundry |
| Quotes             | EIP-712, OpenZeppelin ECDSA, native Midnight tick pricing      |
| Quote book and CLI | Node.js, TypeScript, viem, filesystem or Turso quote store     |
| Web                | React, Be UI, Reown AppKit, wagmi and viem                     |
| Verification       | Anvil, Forge, Vitest, Biome, Slither                           |

## Features

- **Two-sided book.** Browse lend bids and borrow asks by tenor. Set the quote window, exact price tick, maker asset cap, and optional allowed taker.
- **Rolling maturities.** The default tenors are 30, 90 and 180 days. Each deployment chooses its own whole-day tenors. The Base tests also exercise 14, 45 and 120 days.
- **Partial fills and cancellation.** A single native budget covers all fills of a signed quote across takers and maturities. Cancellation closes the remaining budget while existing positions continue on Midnight.
- **Revolving wallet bids.** Add `--revolving` to `pnpm cli sign lend`. Once Midnight has withdrawable liquidity, the maker can run `pnpm cli replenish --id DIGEST --market MARKET_ID --units RAW_UNITS` to redeem and reopen proportional principal before expiry. Regular redemption leaves the quote unchanged. See [accounting and deployment notes](docs/architecture.md#signed-quote).
- **Wallet or Blue funding.** Lenders can fund a bid from their wallet or supply the loan asset to Morpho Blue through Midnight’s official callback. Blue funds can earn variable interest until used for a fixed-rate fill. Borrow asks bind collateral per fill and a cumulative cap for the selected Blue market. The configured markets include USDC loans against WETH or cbBTC.
- **Native loan lifecycle.** Read credit, debt, collateral and redeemable liquidity directly from Midnight. Repayment, redemption, collateral withdrawal and liquidation also use the native core.
- **Chain-scoped quotes.** Each signature binds its chain ID and product address. A shared book can serve both chains, and each fill settles on the selected chain.

## Demo

With the tools and archive RPC configured as described under [Development](#development), run the Ethereum demo on a local Anvil fork.

```sh
pnpm demo:fork
pnpm gas:receipt:check
```

The demo fills both sides of the book, shows a shared bid budget across maturities, and executes repayment, redemption and overdue liquidation. It also funds a bid from Blue, verifies interest accrual and partial settlement, then cancels the bid and withdraws the remainder. Anvil uses signing chain ID `31337`. The replay writes receipts, balance deltas and benchmarks to `artifacts/demo/replay.json`.

[Recorded replay](docs/replay.md) · [Fork and CLI runbook](docs/fork.md)

## Web app

The rate chart uses the selected interval to set the history window. Daily points cover 30 days, and intraday points cover 60 intervals. The x-axis shows up to five time labels.

The order ticket opens on Lend with Market selected. The Borrow market ticket shows the connected wallet’s collateral-token balance beside the Collateral label.

The cancellation review highlights the remaining quote amount and groups signed and filled amounts on one line. It shows the market, fixed APR, rolling maturity, quote expiry, and what happens to existing positions and any unused Morpho Blue funds or locked collateral.

For Blue-backed lends, **Cancel quote** frees the unused balance for a new Blue-funded quote. **Cancel and withdraw** confirms cancellation first, then asks you to withdraw the Blue deposit to your wallet. The withdrawal requires available Blue liquidity and no other open quotes using that deposit. If only cancellation confirms, use **Withdraw Blue** on the closed quote to retry the withdrawal.

Run `pnpm dev` or `pnpm dev:base` for the [local Base mainnet app](http://127.0.0.1:5173/?chainId=8453). This uses the deployed [v4 TermProduct](https://basescan.org/address/0x818950783F5E8135Eab848a695518763c24e9625) from block 74577535. The local API uses Turso. The Base browser build supports real user-confirmed transactions on this unaudited deployment. See [wallet controls and recovery](docs/base-poc.md#base-wallet-controls) before using funds. Run only one quote writer for that database. See [Base startup and indexer instructions](docs/base-poc.md#local-base-mainnet).

The Base mainnet warning appears above the navigation. Dismissing it saves that preference in the browser for the current TermProduct address.

### Optional Anvil demo

Run `pnpm dev:fork` and open the [local app](http://127.0.0.1:5173/). This starts a real, pinned Ethereum Anvil fork, deploys TermProduct, and connects the quote book and wallet. The picker and market URLs use the ordered public list in [markets.ts](apps/web/src/config/markets.ts). Choose a market to open its terminal or use `/<blue-market-id>?chainId=1` for Ethereum and `?chainId=8453` for Base. **Midnight only** is an optional filter. [Add or remove a UI market](docs/base-poc.md#configure-the-frontend-market-list). Choose 30, 90, 180 or a custom number of days. The public terminal uses a nearby listed Midnight maturity as a reference for its chart, book, quotes, wallet positions and activity. Market previews project the reference quote’s simple APR over the chosen rolling tenor. Limit previews use the entered APR. Lenders supply the loan asset. Borrow limit previews estimate collateral from USD prices, maturity debt and a minimum health factor of 1.1. Only tenors enabled by the fork contract can be submitted on the fork. Public previews do not sign or submit orders. On the active local fork, opening a supported pair at `/<blue-market-id>` selects its local order book. The development server uses a single product for all configured IDs on that fork. Each ID has its own book, signed terms and fill history. Other pairs remain available for public previews.

The local Anvil server checks newly published quotes against the same product, Blue ID and tenor. It prioritizes the best compatible price, then earlier publication, and skips self-trades and restricted counterparties. Matching uses the lender’s tick if the borrower’s minimum price is covered after settlement fees. A single transaction consumes both signed budgets and opens one loan. Any unfilled amount stays on the book. The standalone server does not run a relayer. On Base a user can review a crossing pair with **Match orders** and pay gas to settle it.

On each side of the Loan Book, rows with the same displayed APR share one size. The total column is cumulative. When a trading row contains multiple quotes, choose the individual quote in the market ticket before reviewing the fill.

To test automatic partial fills, publish a 100 USDC lend bid and a 25 USDC borrow ask from different test wallets at the same APR and tenor on an empty, zero-fee book. Expect one 25 USDC fill and 75 USDC remaining on the bid. Wallet approvals include the outstanding budgets of other open quotes sharing the same token and spender. In the web app, choosing Wallet for a lend limit first deposits the amount into the selected Blue market, then publishes a Blue-backed quote. Unfilled funds earn variable Blue interest. Signing or publication failure leaves confirmed funds in Blue; retry the same order to reuse the deposit. Cancellation or expiry leaves unused funds in Blue until withdrawn. CLI wallet bids still retain funds in the wallet, where external spending or revoked approvals can limit executable size.

To test both sides, fund the first Anvil account, connect **Anvil Test Wallet**, choose **Limit**, and publish a quote. For borrow asks the form suggests collateral using the fork oracle and the Blue LLTV. Fund and select the second account, then publish a crossing quote to test matching or choose the first quote to review a manual fill. Use `FORK_NETWORK=base pnpm dev:fork` with `BASE_ARCHIVE_RPC_URL` for a separate Base fork. The seeded history is Ethereum-only. [Fund and select Anvil test accounts](docs/fork.md#fund-and-select-anvil-test-accounts)

Borrower positions offer a single **Manage** button in My positions and the market positions panel. It opens three tabs: **Add collateral**, **Remove collateral**, and **Repayment**. Each tab uses the market ticket’s amount control and a percentage slider. Add collateral ranges over the wallet collateral balance; Remove collateral ranges over posted collateral and still requires the health check. Repayment ranges up to the smaller of wallet balance and debt, and includes a **Max** control. Enter a partial amount, or use Max to repay the full debt when the wallet balance covers it. Collateral removal is simulated against the current position and oracle price and must leave the position healthy. After repayment, **Release all collateral** in the Remove collateral tab releases the remaining collateral.

The fork seeds 72 signed rolling-tenor quotes and 144 real partial fills across 30, 90 and 180 days, spread over roughly four hours of chain time. The chart shows simple APR for executed lend bids and borrow asks and refreshes as new trades settle. Raw history keeps the compounded APY values. Publication metadata records both server receipt time and the chain timestamp observed when the book accepted a quote. The seed writes its transaction hashes, block numbers and timestamps to `artifacts/fork-history.json`. With the app running, `pnpm history:check` verifies every seeded receipt and timestamp, both APY calculations, and remaining quote budgets. Set `FORK_WEB_URL` if the app uses a port other than 5173.

Set `FORK_SEED_HISTORY=0` for an empty book, or `FORK_HISTORY_STEPS` (2–48) to change the number of history batches. Intraday history must fit after the pinned fork block. Native API liquidity is shown separately because those offers settle through the native router and cannot be filled as TermProduct quotes. Use `pnpm dev:web` with `BOOK_URL` to connect the frontend to an existing quote book.

```sh
# Set ETHEREUM_ARCHIVE_RPC_URL in .env before starting the fork
pnpm dev:fork
```

After a fill, **My positions** discovers the wallet’s markets from product fill events and reads balances directly from Midnight. You can repay, release collateral or look up a position by market ID. Use **My quotes** for cancellations and withdrawals of unused Morpho Blue funding. This demo uses local Anvil. The separate Base launcher has no faucet, unlocked accounts or server signing.

## Architecture

| Package                              | Role                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| [`contracts/`](contracts/)           | `TermProduct` validates quotes and price bounds, arranges collateral, and ratifies each fill against Midnight. |
| [`apps/orderbook/`](apps/orderbook/) | Stores signed quotes, reads live budgets and funding, and reconciles product fill events.                      |
| [`apps/indexer/`](apps/indexer/)     | Envio HyperIndex app for TermProduct fills, quote activity and wallet market discovery over GraphQL.           |
| [`apps/web/`](apps/web/)             | Browses quotes, reviews fills, and reads or manages native positions.                                          |
| [`apps/cli/`](apps/cli/)             | Signs, publishes and fills quotes, reads positions, and calls native lifecycle methods on local forks.         |
| [`packages/sdk/`](packages/sdk/)     | Exposes typed ABIs, quote hashing, pricing math, network profiles and chain reads.                             |

The maker signs a quote for a product deployment and publishes it to the book. The taker submits a bounded fill to `TermProduct`, which derives the maturity, checks the live Midnight terms, and settles atomically. Midnight records the lender’s credit and the borrower’s debt and collateral.

The book reads chain state and product logs through RPC. The CLI reads a position directly when its chain, market ID and wallet are known. Wallet-wide market discovery can use Morpho’s position API.

[Architecture, signed quote schema and sequence diagrams](docs/architecture.md) · [Position discovery](docs/networks.md#position-discovery)

The quote book reads TermProduct fill history from RPC logs by default. The optional Envio indexer stores that history in a GraphQL API. Use `pnpm indexer:dev` with Docker for an Anvil fork or the default `config.yaml` for the deployed Base product on Envio Cloud. `pnpm indexer:check` verifies the handlers offline. [Indexer setup](apps/indexer/README.md) · [Optional Fly integration](docs/base-poc.md#2-envio-cloud-for-enabled-products)

## Verified networks

The addresses below are the native Midnight cores used by the fixtures. Deploy one `TermProduct(core, initialTenors, factory)` per network. Use the official Midnight core and BlueBuyCallbackFactory. The contract resolves both assets, the oracle and LLTV directly from the signed Blue ID. See [risk policy and signature changes](docs/architecture.md#market-and-tenor-policy) before deploying.

Edit only the per-chain `blueMarketIds` array in [chains.json](packages/sdk/chains.json) to list or delist a server book. Browser visibility is configured separately. Restart the API or rebuild its image. No asset address, native market ID, administrator transaction or redeployment is needed. Unlisted quotes remain valid onchain until closed. [Deployment and delisting runbook](docs/base-poc.md#enable-a-product)

| Network  | Chain ID | Pinned fork block | Native Midnight core                                                   |
| -------- | -------: | ----------------: | ---------------------------------------------------------------------- |
| Ethereum |        1 |        26,598,293 | [`0x471686c42792F93528B000beF54bC10E3aa2045f`](fixtures/ethereum.json) |
| Base     |     8453 |        68,500,600 | [`0xAdedD8ab6dE832766Fedf0FaC4992E5C4D3EA18A`](fixtures/base.json)     |

[Network specifications](docs/networks.md) · [Example deployment profiles](fixtures/deployments.example.json)

## Ethereum gas benchmark

Gas is measured per fill transaction. Each fill evaluates one signed price tick. These mined Anvil receipts compare 4,000 USDC settlements at the same tick and collateral size. The native baseline includes collateral supply and take. Authorization, approvals and market preinitialization are outside the measured transactions.

| Fill       | Market state before fill     | Product gas per fill | Native supply + take | Product overhead |
| ---------- | ---------------------------- | -------------------: | -------------------: | ---------------: |
| Lend bid   | New maturity, full fill      |              657,037 |              535,798 |          121,239 |
| Lend bid   | Preinitialized, partial fill |              500,445 |              375,230 |          125,215 |
| Borrow ask | New maturity, full fill      |              704,534 |              535,984 |          168,550 |
| Borrow ask | Preinitialized, partial fill |              547,954 |              375,416 |          172,538 |

The Blue-funded demo fill used **745,644 gas** for 2,000 units.

Quote signing and publishing use zero onchain gas. [Full gas report](docs/gas.md) · [Receipt baseline](fixtures/receipt-gas.json)

## Development

Use Node.js `26.13.0`, pnpm `12.18.0`, and Foundry `1.7.1`. Foundry uses the pinned Solidity `0.8.34` compiler. Static analysis uses Slither `0.11.5`.

```sh
pnpm install --frozen-lockfile
cp .env.example .env
```

Use the root example for local development and fork runs. Use the service examples when configuring the Fly backend, a local Anvil indexer, or the web build. The Base Envio Cloud config needs no environment variables. [Fly backend example](.env.fly.example) · [Local indexer example](apps/indexer/.env.example) · [Web build example](apps/web/.env.example)

| Configuration                           | Purpose                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| `ETHEREUM_ARCHIVE_RPC_URL`              | Archive RPC for the pinned Ethereum fork tests, gas checks and demo          |
| `BASE_ARCHIVE_RPC_URL`                  | Archive RPC for pinned Base fork tests and `FORK_NETWORK=base pnpm dev:fork` |
| `READ_RPC_URL`, `WRITE_RPC_URL`         | RPCs for standalone book and CLI use. CLI broadcasts require local Anvil.    |
| `PRODUCT_ADDRESS`, `PRODUCT_FROM_BLOCK` | Product deployment and starting block for event reads in single-network mode |
| `TERM_DEPLOYMENTS_FILE`                 | JSON profiles for one quote book serving multiple deployments                |

For a standalone book, configure the relevant product and RPC settings, run `pnpm book`, and use `pnpm cli book` from a second terminal. Pass `--deployment <id>` to select a configured profile. The self-contained fork demo deploys and starts its own book.

## Verification

Husky installs Git hooks through `pnpm install` (or `pnpm prepare` for an existing
checkout). Before each commit, `pnpm precommit` checks formatting, lint, types, and
all offline TypeScript, indexer, and Solidity tests. Formatting and lint checks
report issues. Run `pnpm format` to apply formatting changes. Build and indexer
checks write local artifacts and generated type declarations. Node.js, pnpm, and Foundry must be available
in the committing process's PATH. Commit messages must follow Conventional
Commits, for example `fix(orderbook): release expired reservations`.

Run `pnpm audit:deps` to check all workspace production, optional, and development
dependencies against registry security advisories. This requires network access.

```sh
pnpm check
pnpm coverage
pnpm test:fork
pnpm test:fork:base
pnpm gas:fork:check
```

`pnpm check` runs builds, ABI and fixture checks, formatting, linting, types, secret-free tests and the unit gas snapshot check. The fork tests exercise settlement and maturity behavior on pinned Midnight deployments. To run static analysis, install the pinned dependencies from [`scripts/analysis-requirements.txt`](scripts/analysis-requirements.txt) and run `pnpm analyze`.

[Test matrix and coverage](docs/tests.md) · [Reviewed static-analysis findings](docs/static-analysis.md)
