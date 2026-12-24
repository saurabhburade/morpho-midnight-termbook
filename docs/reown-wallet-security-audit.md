# Reown wallet modal security review

Reviewed December 24, 2026. Scope covers the web app’s existing wallet and Base transaction flow, plus a proposed replacement of RainbowKit with Reown AppKit `1.8.24` and its Wagmi adapter `1.8.24`. This is the latest stable adapter line compatible with the repository’s Wagmi 2.19.5. The candidate was resolved in a temporary workspace using the existing lockfile and supply-chain settings.

The candidate introduces one moderate dependency advisory and retains two existing advisories. A second candidate with three patched transitive versions resolved successfully and returned zero known production dependency advisories. Registry signatures verified for all 548 production packages audited in that candidate. Both graphs report the same existing React and `ws` peer warnings. The modal integration and wallet interoperability still need runtime verification.

## High

**1. WalletConnect transitively pulls affected `es-toolkit`.** The current lockfile resolves `1.33.0` through WalletConnect. The candidate also resolves `1.44.0` through WalletConnect `2.23.7`. The high-severity advisory affects the compatibility template compiler when used with untrusted options. Reachability from Midnight’s wallet flow remains unverified. The isolated patched graph resolved affected copies to `1.53.1`. [GHSA-mc5p-3gj7-h877](https://github.com/advisories/GHSA-mc5p-3gj7-h877)

## Moderate

**2. Reown’s demo configuration enables a second transaction path.** The shared demo enables Send. AppKit 1.8.24 sends through its Wagmi adapter, outside Midnight’s product-specific account, chain, destination, calldata and simulation checks. An external wallet still handles user confirmation. Use Reown for wallet discovery, pairing and account management. Disable Send, swaps, onramp and payments. Disable embedded email and social wallets in code and in the Reown project settings, since the reviewed adapter gives remote auth settings precedence. [Reown AppKit options](https://docs.reown.com/appkit/react/core/options) · [Reviewed adapter release](https://www.npmjs.com/package/@reown/appkit-adapter-wagmi/v/1.8.24)

**3. Reown AppKit adds affected `semver` `7.7.2`.** The advisory covers denial of service from parsing untrusted version ranges. The reviewed release imports `semver` in its version-check script for individual version handling. Browser reachability remains unverified. The isolated patched graph uses `7.8.6` for AppKit. [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)

## Low

**4. Wagmi’s Porto connector pulls affected `hono` `4.13.24`.** Both graphs match an advisory specific to Hono’s AWS Lambda adapters. The quote API uses Node’s HTTP server and the frontend is a static build. The isolated patched graph uses `4.13.26` under Porto. [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m)

**5. Frame protection is missing from the checked-in web deployment config.** [vercel.json](../vercel.json#L1) defines builds and rewrites. The local Base preview also returned no frame protection header. Hosted edge headers were outside the review. Verify the actual public response and configure `Content-Security-Policy: frame-ancestors 'none'` if the app is intended to run as a top-level page only. [MDN frame-ancestors reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors)

## Integration acceptance checks

- Keep [the existing Wagmi session handoff](../apps/web/src/main.tsx#L802) connected to [the Base provider guard](../apps/web/src/base-trading.ts#L94). It rechecks the reviewed account and chain, verifies the pinned runtime and a recent block, simulates Base transactions, and checks the typed quote digest. [Quote publication](../apps/web/src/wallet.ts#L542) verifies the returned signature against the product before publication.
- Limit the WalletConnect session to the supported networks and the methods the integration needs. The reviewed SDK’s default EVM proposal includes additional signing, batching and permission methods. Keep the [Anvil connector](../apps/web/src/wallet-config.ts#L22) gated to local development. Set wallet metadata to the real app origin and verify the dashboard origin allowlist before hosting. [WalletConnect integration guide](https://walletconnect.com/blog/how-to-add-a-connect-wallet-button-to-your-app-or-website)
- Verify QR pairing and a mobile deep link with a test wallet. Verify account changes, chain changes, disconnect and reconnect, and run mocked signing and transaction requests through Midnight’s guards before enabling real transactions. The existing Base guard and Anvil account tests passed all seven cases against stub providers.

Production dependency results came from `pnpm audit --prod --json`. Package provenance was checked with `pnpm audit signatures --prod`. Solidity contracts, production infrastructure, Reown dashboard access, and live signing and broadcasting are outside this review. The Reown dependency changes stayed in the temporary workspace.
