# Gas benchmarks

Measurements use Ethereum block 26598293, hash `0x1c6d024f16dc4d2cdd5a5b70cc39fa5278424d225383435e201eab86019364e3`. Foundry 1.7.1 compiled with Solidity `0.8.34+commit.80d5c536`, Osaka, via IR, optimizer enabled with 466 runs, and no bytecode hash. The fork tests use runtime chain ID 1. The transaction replay uses Anvil signing chain ID 31337 and the real pinned Midnight core and oracles.

```sh
pnpm gas
pnpm gas:check
pnpm gas:fork
pnpm gas:fork:check
pnpm demo:fork
pnpm gas:receipt:check
```

## Whole-transaction receipts

The measurements use the EIP-712 version 4 product with wallet and Blue bid funding on the pinned Ethereum fork. They set the CI baseline with a 3% tolerance.

The table uses mined receipt `gasUsed`, including transaction intrinsic gas and refunds. Calldata bytes are the byte length of the transaction input. The deployment input includes constructor arguments. Setup authorizations and approvals are separate transactions. Signed quote creation and HTTP publication each use zero onchain gas.

| Operation                                  |  Gas used | Input bytes |
| ------------------------------------------ | --------: | ----------: |
| Deployment                                 | 6,034,547 |      29,398 |
| Product authorization, representative      |    47,730 |         100 |
| USDC approval to core                      |    55,558 |          68 |
| WETH approval to product                   |    46,064 |          68 |
| USDC approval to product                   |    55,570 |          68 |
| Ask, first partial and new maturity        |   721,670 |         836 |
| Wallet bid, first partial and new maturity |   652,297 |         836 |
| Wallet bid, later partial and new maturity |   652,297 |         836 |
| Blue supply                                |   116,879 |         324 |
| Blue bid, first partial and new maturity   |   745,644 |         836 |
| Cancel quote                               |    31,416 |         100 |
| Withdraw remaining Blue supply             |    96,927 |         292 |
| Repay at maturity                          |    90,275 |         612 |
| Redeem credit                              |    75,743 |         548 |
| Withdraw collateral                        |    52,726 |         580 |
| Post-maturity liquidation                  |   163,486 |         740 |
| Reverted price-bound fill                  |   281,617 |         836 |

The Blue-funded replay separately measures a 2,000-unit partial bid fill at 745,644 gas. The supply measurement excludes callback creation and token approval.

## Native comparison

Each row starts from the same Anvil snapshot, uses the same planned execution timestamp, tick, settlement size of 4,000 USDC, and amount of borrower collateral. The rows marked preinitialized start after a separate native `touchMarket` transaction, with no positions open. Product and native executions are mined as separate transactions, so the comparison does not carry warm storage from setup. The native leg uses the deployed SetterRatifier, a separate collateral supply transaction, and a callback-free take. On bid takes, the maker funds USDC directly in both legs. On ask takes, the lender pays Midnight directly in the native leg and funds TermProduct for the exact settlement in the product leg. The product validates the EIP-712 quote, checks the taker’s asset bound, and supplies collateral atomically with its take. The native leg requires maker authorization for SetterRatifier and a separate ratification transaction. Ratification, approvals, and any pre-touch are setup outside the delta.

| Scenario                            | Product fill | Native supply | Native take | Native total | Product gas above native | Input bytes (product / supply / take) |
| ----------------------------------- | -----------: | ------------: | ----------: | -----------: | -----------------------: | ------------------------------------: |
| bid first maturity full             |      657,037 |       284,934 |     250,864 |      535,798 |                  121,239 |                      836 / 548 / 1348 |
| bid preinitialized maturity partial |      500,445 |       124,354 |     250,876 |      375,230 |                  125,215 |                      836 / 548 / 1348 |
| ask first maturity full             |      704,534 |       284,934 |     251,050 |      535,984 |                  168,550 |                      836 / 548 / 1348 |
| ask preinitialized maturity partial |      547,954 |       124,354 |     251,062 |      375,416 |                  172,538 |                      836 / 548 / 1348 |

The full receipt baseline records each setup, settlement, comparison and revert. Native ratifier provenance comes from the verified Ethereum deployment. [Receipt baseline](../fixtures/receipt-gas.json) · [SetterRatifier verified source](https://sourcify.dev/server/v2/contract/1/0xb72c416382c8A6399D0765CebfB032F040B00B3c?fields=abi,sources)

## Forge measurements and regression policy

Forge `.gas-snapshot` records whole unit-test gas for bid and ask signature checks. `.gas-snapshot-fork` records whole fork benchmark test gas, including the calls the test performs. The named `contracts/snapshots/fork.json` values measure call gas inside the benchmark test. Deployment and the reverted fill are measured with gas counters around the operations. Health liquidation used 66,694 gas in the warm Forge call under an isolated lower-oracle fixture. Calls later in a Forge test may share warm storage. Use the receipt comparisons for cold transaction totals. The two gas commands also run `forge test --gas-report`. [Named fork snapshots](../contracts/snapshots/fork.json) · [Foundry gas snapshots](https://getfoundry.sh/reference/cheatcodes/gas-snapshots)

CI checks both Forge snapshot files within 3% and enforces a 3% upper bound on each transaction scenario in the Anvil replay. After an intentional gas change, run the two gas generation commands and the replay at the same pin. Review measured deltas, update the receipt measurements from `gasUsed` in the replay, then run all three check commands.
