# Morpho Midnight rolling-tenor lending

This workspace implements lending bids and borrowing asks on the Ethereum Morpho Midnight core. Makers sign fixed-rate quotes offchain. Takers choose a quote and originate a position with a maturity set by the execution block timestamp plus the signed tenor. Each quote has one maker-asset budget on Midnight across all takers and maturities.

## Quick start

Use Node 26.13.0, pnpm 12.18.0, and Foundry 1.7.1. Foundry installs Solidity 0.8.34 when needed. Install Slither 0.11.5 separately for static analysis.

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm coverage
python -m pip install -r scripts/analysis-requirements.txt
pnpm analyze
```

Copy `.env.example` to `.env` and set `ETHEREUM_ARCHIVE_RPC_URL` to an Ethereum archive endpoint serving block 26598293. Explicit fork commands require a verified upstream. The demo starts an isolated loopback Anvil with signing chain ID 31337 by default.

```sh
pnpm test:fork
pnpm gas:fork:check
pnpm demo:fork
```

The demo prints both sides of the book, decoded fill events, positions and balances. It writes receipts, benchmark comparisons, and replay state to `artifacts/demo/replay.json`. All demo transactions are local.

## Repository

| Path              | Contents                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| `contracts/`      | TermProduct, deployment-matched Midnight Solidity dependencies, Foundry tests and gas snapshots |
| `packages/sdk/`   | Generated viem ABIs, typed quotes, tick and settlement math, and chain reads                    |
| `apps/orderbook/` | Signed quote persistence and chain reconciliation                                               |
| `apps/cli/`       | Signing, book, fill, position and native lifecycle commands                                     |
| `fixtures/`       | Pinned block, template and deployed ABI provenance                                              |
| `docs/`           | Architecture and sequence diagrams, fork runbook, test matrix and measured gas                  |

- [Architecture and signed quote schema](docs/architecture.md)
- [Fork and CLI runbook](docs/fork.md)
- [Test matrix and verification](docs/tests.md)
- [Gas benchmark report](docs/gas.md)
- [Recorded Anvil replay](docs/replay.md)
- [Reviewed static-analysis findings](docs/static-analysis.md)
