# Dependency security audit

The Reown AppKit migration was checked on 2026-12-24. The production graph returned
zero known advisories with patched `es-toolkit`, `semver`, and `hono` versions.
Registry signatures verified for all 548 production packages audited. See the
[Reown wallet security review](reown-wallet-security-audit.md) for the migration scope.

The workspace-wide results below are from 2026-12-23 and include Husky and commitlint.

## JavaScript workspace

`pnpm audit --json` checked the shared workspace lockfile, including production,
development, and optional dependencies. It reported two advisories: one high and
one low; no critical or moderate advisories.

| Dependency   | Installed | Severity | Patched version | Advisory                                                                 |
| ------------ | --------- | -------- | --------------- | ------------------------------------------------------------------------ |
| `es-toolkit` | 1.33.0    | High     | >=1.53.1        | [GHSA-mc5p-3gj7-h877](https://github.com/advisories/GHSA-mc5p-3gj7-h877) |
| `hono`       | 4.13.24   | Low      | >=4.13.26       | [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m) |

Both are transitive production dependencies of `apps/web`: `es-toolkit` comes
through WalletConnect/Reown, and `hono` through Porto, under wagmi's connectors.
These were dependency advisory matches. Application exploitability was outside
that scan's scope. The Reown migration applied compatible overrides for both packages.

`pnpm audit signatures` verified registry signatures for all 682 packages it
audited. Signature verification checks package provenance separately from known
vulnerability advisories.

## Python tooling

`pip-audit -r scripts/analysis-requirements.txt` resolved and checked 46 packages
for the pinned Slither tooling in an isolated temporary environment. It found no
known vulnerabilities. Transitive Python versions are resolved at audit time;
the requirements file pins Slither but does not lock its entire dependency tree.

## Coverage limits and reruns

The vendored Solidity sources in `contracts/lib/midnight` and
`contracts/lib/openzeppelin-contracts` are outside npm/PyPI registry audit coverage.
They need a separate source and upstream-advisory review; this report does not
claim that those libraries have been security audited. Native tools such as
Foundry, Node.js, and the Solidity compiler are also outside these package scans.

Run `pnpm audit:deps` and `pnpm audit signatures` to repeat the JavaScript checks.
Use `pip-audit -r scripts/analysis-requirements.txt` in an isolated Python
environment for the analysis tooling. Results reflect advisories known at the
time of each run.
