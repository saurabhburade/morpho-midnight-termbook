# Solidity static analysis

`pnpm analyze` runs Slither 0.11.5 against the product sources and fails on high-severity findings. Foundry compiles the product with the pinned Solidity 0.8.34 compiler. The gate excludes test helpers and vendored Midnight and OpenZeppelin dependencies from findings on dependency files.

## Reviewed exceptions

| Detector               | Scope                                           | Rationale                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `arbitrary-send-erc20` | `_pull` token transfer                          | `fill` verifies the maker signature and taker restriction before calling the private collateral and settlement helpers. The payer is the caller for bid collateral and ask USDC. For ask WETH, the payer is the verified maker, the transfer uses the signed WETH rate and cumulative cap, and the caller posts the WETH to that maker’s Midnight position. Token allowances separately limit each transfer. |
| `reentrancy-balance`   | `_prepareCollateral` call to `supplyCollateral` | The caller holds the transient fill lock throughout collateral transfer, native supply and balance verification. The configured collateral tokens and core are fixed at deployment.                                                                                                                                                                                                                          |
| `reentrancy-balance`   | `_take` call to `take`                          | The transient fill lock covers settlement and the balance checks. For Blue bids, the offer uses the callback registered for the maker and signed salt by the deployment’s factory. Midnight receives the exact taker, receiver and empty taker callback directly from the product. The read-only ratifier checks the active digest, taker and full offer.                                                    |

The Solidity transient variables implement the lock and ratification context directly so Slither can parse them. The lock spans the whole fill. The digest and taker are set just before native settlement and cleared immediately afterward. Transaction rollback clears intermediate context writes when settlement reverts.

## Reported findings

- `incorrect-equality` flags intentional checks for exact settlement amounts, zero opposite-side positions, exact token deltas and zero amounts in integer rounding. Balance checks use differences from the transaction’s starting balances, so existing balances are supported.
- `unused-return` flags the diagnostic detail from OpenZeppelin `ECDSA.tryRecover` and the ID returned by `touchMarket` in the preview. The signature check uses the recovery status and signer. The preview derives the same market ID independently.
- `reentrancy-benign` flags clearing the active context after the core call. That context must remain live for the synchronous ratifier check. Its cleanup is protected by the fill lock.
- `timestamp` flags the execution block timestamp and values derived from the selected maturity market. The signed time window and rolling maturity both use the timestamp by design. Native tick spacing, fees and balances are read for that market in the same transaction.
- `naming-convention` flags `MIDNIGHT()` and `BLUE()`. These names match the official factory ABI.

The isolated local run exited 0 and analyzed 25 contracts with 101 enabled detectors. Slither reported 24 medium, low or informational results in the categories above. The three call-site exceptions are recorded in the source and all other high-severity detectors remain enabled.
