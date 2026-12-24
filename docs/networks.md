# Midnight network specifications

The product can run on Ethereum and Base through one quote-book service. Each deployment settles against its own Midnight core, resolves assets from the selected Blue ID, and signs quotes for its own chain ID and product address. Positions are identified by chain, market, and wallet. A wallet connects to the selected chain for the transaction.

| Spec                       | Ethereum              | Base                  |
| -------------------------- | --------------------- | --------------------- |
| Live chain ID              | 1                     | 8453                  |
| Suggested local signing ID | 31337                 | 31338                 |
| Verified fork block        | 26598293              | 68500600              |
| Demo loan token            | USDC, 6 decimals      | USDC, 6 decimals      |
| Demo collateral            | WETH, product index 0 | WETH, product index 0 |
| Pinned probe layout        | USDC then WETH        | WETH then USDC        |
| Launch tenors              | 30, 90, 180 days      | 30, 90, 180 days      |
| Funding for resting bids   | Wallet or Morpho Blue | Wallet or Morpho Blue |

The fixtures record exact bytecode hashes, template IDs, token and oracle addresses, risk parameters, and block hashes. Both Midnight deployments matched the pinned ABI and runtime code hash. [Ethereum fixture](../fixtures/ethereum.json) · [Base fixture](../fixtures/base.json) · [Morpho addresses](https://docs.morpho.org/developers/contracts/addresses/#morpho-midnight) · [Base Sourcify record](https://sourcify.dev/server/v2/contract/8453/0xAdedD8ab6dE832766Fedf0FaC4992E5C4D3EA18A)

## Configure the product

Deploy one `TermProduct(core, initialTenors, factory)` per chain. Pass the official Midnight `BlueBuyCallbackFactory` address recorded in that network’s fixture. The SDK checks its address and runtime code hash. Every Blue ID resolves independently to a single collateral at index zero. Pinned native markets are upstream verification probes only. Choose the available tenors in seconds at deployment, in whole-day increments. For example, use 14, 45, and 120 days by passing their durations in seconds. The order book and CLI discover that list from the deployed product. Fee previews simulate Midnight’s pricing through `eth_call`, including market initialization for a new maturity. Midnight applies its own fee formula to any configured tenor.

Use the [example deployment file](../fixtures/deployments.example.json) with `TERM_DEPLOYMENTS_FILE`. Fill in each product address and deployment block, and set its RPC environment variables. Live read profiles default to the network’s canonical chain ID. Set `chainId` explicitly when connecting to a local fork. Use a single profile per chain and product. The server reads blueMarketIds from the SDK chain file. Storage is scoped by signing chain, product, policy and trading ID. Add `--trading-market "$BLUE_ID"` when several markets are listed. The existing single-network Ethereum environment variables still work.

```sh
pnpm book
pnpm cli deployments
pnpm cli book --deployment base-fork --trading-market "$BLUE_ID"
pnpm cli position --deployment base-fork --trading-market "$BLUE_ID" --market "$MARKET_ID" --user "$WALLET"
BASE_ARCHIVE_RPC_URL="$BASE_ARCHIVE_RPC_URL" pnpm test:fork:base
```

On the shared HTTP service, use `GET /deployments` for the available profiles and add `?deployment=base-fork-<blue-id>` to book and quote requests. The CLI requires local Anvil for transaction broadcasts. A public deployment can serve the quote book over a live read RPC.

## Position discovery

The CLI reads credit, debt, collateral, and redeemable liquidity directly from Midnight when the chain and market are known. For a wallet-wide portfolio, use Morpho’s paginated position API to discover market IDs, then read the selected positions onchain for current balances and transactions. Leave `active_only` unset when the UI needs to show matured positions. A product-specific activity feed can use our `Filled` events and their quote digests to identify fills originated here. [Morpho position listing API](https://docs.morpho.org/api/midnight/positions/list-positions/)

## Fixed lending and idle capital

A lend bid can draw from the lender’s wallet or an official `BlueBuyCallback` registered to the lender. The signed Blue market ID and quote salt fix the funding source. Funds supplied to the callback can accrue Blue’s variable rate while a bid rests. A fill withdraws the exact required assets and opens a fixed-rate position on the same chain in one transaction. The unfilled balance remains in Blue until used or withdrawn. The book caps estimates by the remaining quote budget and the callback’s available liquidity. [Morpho callback documentation](https://docs.morpho.org/developers/midnight/concepts/callbacks/) · [Blue bid CLI commands](fork.md#blue-funded-lend-bids)

## Verification

The Base fork test executes a bid and an ask against the pinned native core and verifies that both use collateral index 0. A two-node local replay loaded Ethereum and Base into one book, published and filled a Base ask, read the resulting position onchain, and confirmed that the Ethereum book rejects and excludes the Base quote. The Ethereum lifecycle replay and receipt gas check passed against the revised implementation. All settlement transactions ran on local forks.
