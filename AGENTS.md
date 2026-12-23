# Repository guidance

## Project

Morpho Midnight Rolling-Tenor Lending is a TypeScript and Solidity monorepo for
fixed-rate lending. Makers publish signed quotes offchain; fills settle through
`TermProduct` into native Midnight positions. Each fill matures at its execution
timestamp plus the signed tenor.

Read `README.md` for setup and product behavior, `docs/architecture.md` for quote
and settlement details, and `docs/tests.md` for the verification matrix.

## Repository map

- `contracts/src/`: Solidity settlement contracts.
- `contracts/test/`: Foundry unit, fuzz, invariant, gas, and fork tests.
- `packages/sdk/`: Shared ABIs, quote types, pricing math, network profiles, and chain reads.
- `apps/orderbook/`: Quote storage, matching, funding checks, and execution history.
- `apps/web/`: React trading interface and wallet integrations.
- `apps/cli/`: Quote, position, and local fork commands.
- `apps/indexer/`: Envio HyperIndex handlers, schema, and offline tests.
- `fixtures/`: Pinned network configurations and verification baselines.
- `scripts/`: Development, ABI generation, fork, and verification utilities.

## Development

Use the versions pinned in `package.json`, `.nvmrc`, and the project configuration.
The documented toolchain is Node.js 26.13.0, pnpm 12.18.0, Foundry 1.7.1, and
Solidity 0.8.34.

```sh
pnpm install --frozen-lockfile
pnpm dev:web       # Frontend connected to an existing quote book
pnpm dev:fork      # Full local Anvil environment; requires an archive RPC
```

Use `.env.example` to understand configuration. Keep private keys, RPC credentials,
and local environment values out of source control and command output. CLI
broadcasts and development wallet writes are intended for local Anvil.

## Implementation conventions

- Inspect the working tree before editing and preserve unrelated work.
- Follow nearby TypeScript ESM, React, and Solidity patterns. Use the repository's
  Biome and Forge formatting configuration.
- Put shared chain and financial logic in the SDK when multiple apps need it.
- Keep token amounts in integer base units and use the existing pricing helpers;
  avoid floating-point arithmetic for settlement amounts.
- Preserve chain and product scoping, rolling maturity semantics, shared quote
  budgets, partial fills, cancellation, and collateral health checks.
- When contract interfaces change, run `pnpm generate:abi`. Do not hand-edit
  `packages/sdk/src/abi.generated.ts`. Check indexer ABI consumers as well.
- Avoid editing dependency directories, build output, caches, or generated indexer
  files as source changes. Regenerate artifacts through their owning scripts.
- Update relevant documentation when commands, configuration, or behavior change.

## Verification

Choose checks that cover the changed behavior. TypeScript tests generally live
beside implementation files as `*.test.ts`; Solidity tests live in
`contracts/test/`.

```sh
pnpm exec vitest run path/to/file.test.ts
forge test --root contracts --match-contract ContractName
pnpm indexer:check
pnpm typecheck
pnpm format:check
pnpm lint
pnpm precommit
pnpm check
```

`pnpm check` runs builds, ABI drift checks, formatting, linting, types, fixture
checks, offline tests, and unit gas snapshot verification. Fork validation is
separate: `pnpm test:fork` and `pnpm test:fork:base` require their configured
archive RPCs. See `docs/fork.md` for the fork runbook. Report which checks ran and
any prerequisites that prevented validation.

Husky runs `pnpm precommit` before commits and commitlint on commit messages.
Use Conventional Commits, for example `fix(orderbook): release expired quotes`.
`pnpm prepare` reinstalls hooks for an existing checkout. Run `pnpm audit:deps`
for the workspace dependency advisory scan; see `docs/dependency-audit.md` for
the recorded results and coverage limits.
