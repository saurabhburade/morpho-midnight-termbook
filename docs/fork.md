# Fork runbook and fixture provenance

The target is Ethereum chain ID 1, Midnight core `0x471686c42792F93528B000beF54bC10E3aa2045f`, block 26598293, hash `0x1c6d024f16dc4d2cdd5a5b70cc39fa5278424d225383435e201eab86019364e3`. The preflight checks the upstream chain ID, exact block hash and timestamp, core runtime code hash, template `toMarket` return value and its computed native ID, and ABI reads for authorization, tick spacing, and fees.

Run `pnpm test:fork:base` with `BASE_ARCHIVE_RPC_URL` for the pinned Base fork at block 68500600. The suite deploys the candidate product on the fork with chain ID 8453. The public Base product remains unchanged. For interactive testing use `FORK_NETWORK=base pnpm dev:fork` with signing chain ID 31338.

On local chain IDs `31337` and `31338`, use the existing **Limit** ticket for APR quotes with Wallet or Blue. Test a 100 USDC 30-day lend at 8.00% against 40 and 60 USDC asks at 8.00% or higher on an otherwise empty zero-fee book. Expect debt amounts of 40.263014 and 60.394521 USDC with 60 and then 0 USDC principal remaining. Each maturity starts at its own fill. The Ethereum fork command includes both `LimitAprForkTest` and `ExactAprProductForkTest` with local signing chain ID 31337.

For programmatic testing, `TermProduct` supports the programmatic `ExactAprQuote` type in its existing signing domain. `previewExactQuote` checks the maturity amount and the available split at a selected snapshot. Contract-level fills use the lender’s loan-token allowance to Midnight and Midnight authorization for `TermProduct` from both parties. If providing collateral in the fill, the borrower approves `TermProduct` for that collateral token.

The committed ABI and selected Solidity files come from Sourcify match **55977368**, which matched the deployed creation and runtime bytecode. The verified compiler was Solidity 0.8.34, via IR, Osaka, 466 optimizer runs. The upstream Git branch can change independently. [Morpho deployment registry](https://docs.morpho.org/developers/contracts/addresses/#morpho-midnight) · [Sourcify verification record](https://sourcify.dev/server/v2/contract/1/0x471686c42792F93528B000beF54bC10E3aa2045f?fields=all)

`pnpm check:fixture` recomputes the native ID and checks the vendored source and ABI SHA-256 hashes. OpenZeppelin v5.6.1 source files are pinned at commit `5fd1781b1454fd1ef8e722282f86f9293cacf256`. `pnpm generate:abi` regenerates the SDK ABIs from the Foundry artifact and verified core fixture. `pnpm build` checks for drift. The reference template preserves USDC and WETH in that order, each oracle, LLTV and liquidation cursor, the recovery close factor threshold and both gates.

## Local execution

`pnpm test:fork` runs Foundry against pinned Ethereum state with runtime chain ID 1. `pnpm demo:fork` forks the same block with Anvil signing chain ID 31337. An existing development fork can be provided through `FORK_LOCAL_RPC_URL` if it is pristine and matches the pin and chain ID. Both commands try the Ethereum archive URLs in [the SDK chain configuration](../packages/sdk/chains.json) in order, starting with `ETHEREUM_ARCHIVE_RPC_URL` by default. Base tests use the Base list. The first provider to pass every pinned check supplies the fork for the entire run. If no provider passes, the command stops before starting the fork. Restart the command to reselect after an outage. The demo funds its local actors through impersonated USDC transfers and WETH deposits. All prices in the main replay come from the real forked oracles. Only isolated liquidation and fault-injection tests override oracle return values.

The CLI requires loopback HTTP, an Anvil identity and a non-Ethereum signing chain ID before broadcasting. Use disposable local keys with it. The bundled demo keys and signatures are for chain ID 31337 and the local deployment. CI runs the secret-free checks automatically. The manually dispatched **Pinned Ethereum fork** workflow requires the archive RPC secret and publishes the full replay and gas outputs.

## Fund and select Anvil test accounts

Run `pnpm dev:fork` and open the local web app. Open the browser console on that page and list the two unlocked test accounts and the fork's book IDs.

```js
const response = await fetch("/api/dev/rpc", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_accounts",
    params: [],
  }),
});
const { result: accounts } = await response.json();
const books = await (await fetch("/api/deployments")).json();
console.log(accounts);
console.table(
  books.map(({ id, chainId, loanSymbol, collateralSymbol }) => ({
    id,
    chainId,
    loanSymbol,
    collateralSymbol,
  })),
);
```

Use the book ID for the pair you want to trade. This funds the selected account with the pair's loan and collateral tokens and sets it as the preferred Anvil account.

```js
const book = books.find(({ id }) => id === "PASTE_BOOK_ID");
if (!book) throw new Error("Choose an ID from the book table.");
const account = accounts[0];
const funding = await fetch("/api/dev/faucet", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ address: account, deployment: book.id }),
});
if (!funding.ok) throw new Error(await funding.text());
localStorage.setItem("midnight-anvil-account:" + book.chainId, account);
location.reload();
```

Connect **Anvil Test Wallet** if needed after reload, then publish a quote. Run both snippets again with `accounts[1]` to fund and select the second account for the same book. To switch between unlocked accounts during a session, click the wallet address in the header and choose an address under **Switch test account**. This workflow uses the local fork gateway. Supported tokens need a compatible ERC-20 balance layout.

## CLI and API

Set `PRODUCT_ADDRESS` to the address on your local fork, `PRODUCT_FROM_BLOCK` to its deployment block, and `PRIVATE_KEY` to the local actor for write or sign commands. Start the book with `pnpm book`. Keep the fork contract and RPC settings in the root `.env` and copy the [order-book example](../apps/orderbook/.env.example) to `apps/orderbook/.env` for optional backend overrides. If a network lists multiple IDs, add `--trading-market "$BLUE_ID"` to select one. The optional `--blue-market` flag selects a funding source. Native position commands use the actual maturity ID in `--market`. Product collateral always has index zero.

```sh
pnpm cli authorize
pnpm cli approve --token usdc --spender core --amount 100000000000
pnpm cli sign lend --tenor 90 --cap 100000 --expires-in 21600 --tick 4300 --publish
pnpm cli sign borrow --tenor 90 --cap 7000 --expires-in 21600 --tick 4304 \
  --collateral-per-unit-wad 1000000000000000000000000000 --max-collateral 10000000000000000000 --publish
pnpm cli book --tenor 90
pnpm --silent cli book --json
pnpm cli quote --id "$QUOTE_ID"
pnpm cli fill --id "$QUOTE_ID" --units "$UNITS" --limit "$RAW_BOUND" --collateral "$WETH_WEI"
pnpm cli cancel --id "$QUOTE_ID"
pnpm cli position --market "$MARKET_ID" --user "$USER_ADDRESS"
pnpm cli repay --market "$MARKET_ID" --units "$UNITS"
pnpm cli redeem --market "$MARKET_ID" --units "$UNITS"
pnpm cli withdraw-collateral --market "$MARKET_ID" --index 0 --amount "$WETH_WEI"
pnpm cli liquidate --market "$MARKET_ID" --user "$BORROWER" --units "$UNITS" --post
pnpm cli liquidate --market "$MARKET_ID" --user "$BORROWER" --units "$UNITS" --post --submit
```

For borrow asks omit `--collateral` and use the lender’s maximum USDC spend as `--limit`. Enter `--cap` in display USDC. Transaction units, asset bounds, token approvals and collateral are raw integer values. Use `--out` on `sign` to save a quote and `publish --file` to submit it later. Cancel an old quote before replacing it if its budget should close.

The HTTP API provides `POST /quotes`, `GET /quotes/:digest`, and `GET /book?tenor=<seconds>&tradingMarketId=<bytes32>`. Big integers use decimal strings. The filesystem store installs each digest atomically and survives restart. The service obtains current quote status and indexes the product’s fill events from the deployment block on read. Book snapshots include block number, timestamp and stale status. They are for discovery and may age before a submitted transaction is included.

## Blue-funded lend bids

Choose an existing Morpho Blue market on the selected chain with the same loan token as the trading market. The Ethereum fixture lists the USDC market used by the demo as `demoBlueMarket`. Use the same maker wallet for supply, signing, cancellation and withdrawal.

```sh
pnpm cli authorize
pnpm cli blue-supply --blue-market "$BLUE_MARKET_ID" --amount 5000000000
# Set BLUE_SALT to the salt printed by blue-supply.
pnpm cli sign lend --tenor 90 --cap 5000 --expires-in 21600 --tick 4300 \
  --blue-market "$BLUE_MARKET_ID" --salt "$BLUE_SALT" --publish
pnpm cli cancel --id "$QUOTE_ID"
pnpm cli blue-withdraw --blue-market "$BLUE_MARKET_ID" --salt "$BLUE_SALT" --amount all
```

`blue-supply` registers the maker’s callback with the official factory if needed, approves Blue and supplies assets on behalf of the callback. It generates a unique salt unless one is supplied. Reusing a salt lets bids draw from the same position when they also use the same Blue market. Cancel any still-active bids sharing that funding before withdrawing if you intend to stop their fills. Withdrawal accepts raw assets or `all` shares and depends on Blue market liquidity. Quote cancellation or expiry leaves the Blue position in place.

Omit `--blue-market` to sign a wallet-funded bid. Wallet and Blue bids appear in the same book with their funding source and estimated capacity. Quote distribution uses this project’s book and `TermProduct` ratifier. Settlement uses Midnight’s deployed core and callback.
