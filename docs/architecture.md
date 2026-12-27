# Architecture

```mermaid
flowchart LR
    M[Maker wallet] -->|sign quote| B[Quote book]
    B -->|signed payload and block snapshot| T[Taker CLI]
    B -->|read live status and logs| C[Midnight core]
    T -->|choose quote and send bounded fill| P[TermProduct]
    P -->|touch market, supply collateral, take| C
    C -->|ratify exact offer during fill| P
    C -->|fund Blue-backed lend bid| F[Official BlueBuyCallback]
    F -->|withdraw exact fill amount| L[Morpho Blue]
    C --> D[Credit, debt, collateral and liquidity by market]
    M -->|cancel native group| C
    T -->|repay, withdraw, redeem or liquidate| C
```

The service stores and distributes signed payloads. A caller selects and submits each fill. Balances and allowances can back several quotes at once. Estimates come from one block and describe indicative capacity under its price, fee, and funding state. Router admission is governed independently by Morpho. This product distributes its own quotes through its own book.

## Market and tenor policy

Deploy once per chain with `TermProduct(core, initialTenors, factory)`. The official callback factory supplies the Blue address and must reference the same Midnight core. The constructor creates an immutable, stateless MarketResolver. There is no market registry, configuration role or registration call.

The maker signs `tradingMarketId`. The resolver reads Blue’s `idToMarketParams`, recomputes the ID from all five ABI fields including IRM, checks deployed token and oracle code, and requires a positive LLTV below one WAD enabled by Midnight. It copies the exact loan, collateral, oracle and LLTV. The derived Midnight market has one collateral at index zero, the current chain and core, and maturity equal to the execution timestamp plus tenor. Midnight validates the resulting market on touch and enforces health on settlement. The SDK independently reconstructs the market and checks its native ID. No existing Midnight market is required.

**Risk policy for v4.** The liquidation cursor is 0.3 WAD, consistent with the two verified network fixtures. The core must enable it. Both gates are zero. The recovery close factor threshold is zero in raw loan units. This keeps the health-recovery limit active without assigning an invented USD value to an unknown token. A liquidator can be forced to leave a small balance that may be uneconomic to service. The Ethereum fork tests exercise the rejection of a full mild-health liquidation, successful partial recovery, funding rollback and the distinct overdue path. Review this trade-off before production. This is a product policy, independent of Morpho’s [mempool threshold recommendations](https://docs.morpho.org/developers/midnight/concepts/collateral-health-liquidations/).

The EIP-712 domain binds chain and product. `policyHash` is the Keccak hash of the UTF-8 string `Blue.singleCollateral.cursor=300000000000000000.rcf=0.gates=0.v1`. The contract checks it against POLICY_HASH. Both quotes must agree on tradingMarketId, policyHash and tenor for automatic matching. A different Blue funding ID is permitted for a bid with the same loan asset. The signed trading ID always determines the native market. Two Blue IDs differing only in the IRM can converge to identical Midnight terms at the same maturity. Native balances then aggregate by design. Quote budgets and chart attribution remain separate through the signed ID and digest.

Blue is permissionless. A canonical ID proves how a token and oracle are configured, not their economic quality. A manipulated oracle, nonstandard token or missing liquidator coverage can cause losses. Verify token behavior, pricing scale and market liquidity before listing or signing. Exact transfer checks reject incompatible balance changes. The app requires readable ERC-20 metadata. The protocol may reject unsupported LLTVs, disabled cursors, failed prices or unhealthy fills. The public catalog and app listing policy are independent of settlement.

The launch allowlist is 30, 90, and 180 times 86,400 seconds. The deployment constructor installs the policy once. To add a tenor, deploy a new product with the new list. Users authorize it separately and sign quotes for its new EIP-712 domain. Outstanding positions settle directly on Midnight.

## Fill confirmation

Opening a fill confirmation calls `GET /fill-review` with the selected quote ID, taker, debt units, and reviewed assets. The backend orders compatible stored quotes by price and checks candidates at one fresh block until one can cover the full requested amount. Current funding, allowance, authorization, remaining budget, and execution terms determine each candidate's status. Unfillable candidates are returned with their current reason and skipped; the UI updates those rows. Temporary funding failures do not cancel the signed quote and are checked again on a later review. RPC failures stop validation rather than marking quotes invalid.

Borrow fallback preserves the requested proceeds and recalculates debt; lend fallback preserves face value and recalculates payment. The modal checks fresh collateral pricing for borrowing. Confirm repeats candidate validation. A change of quote or settlement amount returns to review and requires another confirmation before any wallet transaction. With no full-size match, submission stops and asks the user to reduce the amount or retry. Token approvals and any Blue withdrawal precede the existing final fill simulation; execution can still revert if state changes before inclusion. This flow does not add event subscriptions or continuous maker polling.

## Signed quote

The domain is `Morpho Midnight Term Product`, version `4`, with the connected chain ID and the TermProduct address. OpenZeppelin ECDSA verifies 65-byte EOA signatures and rejects malformed signatures and high-s malleability. The supported signers are EOAs.

| Field                  | ABI type | Meaning                                                            |
| ---------------------- | -------- | ------------------------------------------------------------------ |
| `tradingMarketId`      | bytes32  | Canonical Blue ID for settlement                                   |
| `maker`                | address  | Quote signer and maker position owner                              |
| `buy`                  | bool     | True for lend bid, false for borrow ask                            |
| `tenor`                | uint32   | Lifetime of each fill in seconds                                   |
| `start`, `expiry`      | uint64   | Inclusive execution timestamp window                               |
| `tick`                 | uint16   | Native tick or encoded APR in basis points                         |
| `maxAssets`            | uint128  | Total maker-side raw loan-token budget                             |
| `continuousFeeCap`     | uint32   | Maximum accepted native continuous fee per second in WAD precision |
| `allowedTaker`         | address  | Zero for open, otherwise a specific caller                         |
| `policyHash`           | bytes32  | Immutable risk policy commitment                                   |
| `salt`                 | bytes32  | Maker-chosen quote identity input                                  |
| `collateralPerUnitWad` | uint128  | raw collateral units per debt unit scaled by 10¹⁸                  |
| `maxCollateral`        | uint128  | Total raw collateral units this ask can post across fills          |
| `blueMarketId`         | bytes32  | Blue funding market for lend bids. Zero selects wallet funding.    |
| `revolving`            | bool     | Allow a wallet-funded lender to restore redeemed principal         |
| `lockCollateral`       | bool     | Require quote-specific collateral escrow for a borrow ask          |

The new quote type requires a new product deployment and fresh signatures. Use a separate book directory for the updated deployment.

The group is `keccak256(abi.encode(keccak256("TermProduct.MidnightGroup.v1"), quoteDigest))`. An identical signed payload has the same group. Changing a signed term or salt opens an independent budget. Cancellation sets the native group consumption to `2^128 - 1`. The product reserves that value by capping normal quote budgets at `2^128 - 2`. It uses `maxUnits = 0` and derives remaining assets from `Midnight.consumed`. Cancellation and expiry close future fills. Settlement and collateral obligations from prior fills continue through their own markets.

## Optional collateral escrow

`lockCollateral` is a signed flag, permitted only for borrow asks. The default is false: collateral stays in the maker's wallet and is pulled at execution. With the flag true, the maker approves the product and calls `lockQuoteCollateral(quote)` before publication. The transaction is authorized by the maker directly; fills still require its signed quote. This deposits the unposted portion of `maxCollateral` into escrow keyed by the quote digest. The call is idempotent and may fund a future quote, but rejects expired, cancelled, or exhausted quotes. Funds cannot be shared across digests or withdrawn while a quote remains open.

Manual fills and automatic matches consume the same escrow, using each fill's upward-rounded collateral requirement. Locked quotes never fall back to wallet allowance. Failed settlement rolls back escrow consumption, posted accounting, and native collateral transfers together. The book reads `collateralEscrow(digest)` for locked quotes, labels their source Escrow, and excludes them from wallet collateral reservations.

The maker calls `withdrawQuoteCollateral(quote, true)` to cancel the native quote group and atomically refund unused collateral. This requires Midnight authorization. With `cancel=false`, refunds require strict expiry (`timestamp > expiry`), native cancellation, or exhaustion of the loan budget. A maker who revokes product authorization can cancel directly on Midnight and then refund with `cancel=false`. Posted collateral remains in the native borrower position. Refunds always go to the maker; retries with an empty escrow return zero. Funding and refund events identify the digest, maker, and transferred amount.

The web option stays disabled and unchecked; web publication rejects lock requests. Programmatic callers use the SDK quote schema and generated ABI. The new schema uses domain version 4 and requires a new product deployment, fresh signatures, and a separate quote-store directory. Earlier deployments and their positions are not migrated. Escrow guarantees token availability, not execution health under changing oracle prices or authorization.

## Pricing and collateral

For a revolving wallet bid, the group limit is the signed cap plus cumulative restored principal, bounded by the native cancellation sentinel minus one. Consumption remains cumulative. Use `quoteStatus.remaining` for the budget and apply wallet balance and allowance limits separately. A quote can stay open longer than its tenor.

Only the maker can call `redeemAndReplenish(quote, marketId, units)`. Midnight pools credit by lender and market, so the maker selects which quote to credit. The product tracks units and principal per digest and market. A withdrawal restores the floor of remaining principal times redeemed units divided by remaining units. The last redemption recovers the rounding remainder. Interest stays in the wallet. A failed withdrawal rolls back all changes. Direct withdrawals through Midnight bypass this accounting and never restore capacity. After expiry or cancellation use native withdrawal.

Debt and credit units use the raw loan-token scale. Settlement uses the deployed TickLib’s integer prices in WAD precision, tenor-dependent native settlement fee, and native side-specific rounding. A bid floors both transfers, using the tick price for the buyer and tick price minus fee for the seller. An ask ceilings both transfers, using tick price plus fee for the buyer and tick price for the seller. Bid caps measure what the maker pays and ask caps measure what the maker receives. The native core pulls the difference into its settlement fee balance. Zero settlement reverts. A budget or funding remainder that cannot produce positive assets at the live fee and grid is shown as dust.

On APR-enabled Base products the CLI signs the requested `--apr` in basis points. Use `--tick` to sign a native grid quote. Elsewhere the CLI’s optional APR input proposes the lowest accessible tick whose price is at least the target price. The CLI displays the signed price and simple annualized indicated APR using 365 days. Its quoted APR excludes fees and settlement rounding. The onchain bound is a minimum net loan-token amount for a bid taker or maximum loan-token cost for an ask taker, evaluated on actual settlement. The current market’s tick spacing and continuous fee apply even if an offer was signed earlier.

For native tick quotes the web limit ticket uses the tick spacing returned by the selected tenor’s Loan Book snapshot. For a lend minimum, it selects the highest valid price at or below the target price. For a borrow maximum, it selects the lowest valid price at or above the target price. The ticket and review show the signed tick’s APR before settlement fees and use that tick’s debt units for maturity and collateral estimates. Publication checks the reviewed tick against live market terms before funding and again before signing.

If a running local Ethereum fork gateway omits tick spacing, the web API reads the product’s market terms for the selected tenor at the same Loan Book snapshot block.

On Base (8453) the SDK reads `supportsExactApr()` for new products and keeps the original tick-only product on native pricing. The order book reports this capability in `/deployments` and the live fee condition as `zeroFees` in `/book`. The wallet independently verifies the deployment and checks the fees before funding and signing. On supported Base products and local Anvil (31337 and 31338), the Limit ticket signs `uint16 aprBps` in place of `uint16 tick` in EIP-712. The existing ABI and stored quote carry `0x8000 + aprBps` in the tick slot. This range lies outside the native grid. Rates range from 0.00% to 327.67% in 0.01 percentage point increments. The APR signature has a distinct type hash and the existing product domain. Both native and APR quotes sort by unit price.

For zero-fee APR fills, the lender’s bid determines the matched rate within the borrower’s maximum. A direct take uses the resting maker’s rate. Each fill owes principal plus `ceil(principal × aprBps × tenorSeconds / (10,000 × 365 days))`. The resolver recovers principal from requested maturity units and rejects noncanonical unit counts. Interest rounds independently on each partial fill. A split order can therefore owe slightly more than a single fill. The product resolves live spacing and uses one or two native takes in the same market and budget group. Both legs must settle atomically with the exact aggregate payment. A fill too small to split into valid payments can revert. The standard `Filled` event records the aggregate, and `AskMatched` links a matched borrower. Blue funding uses the same registered callback for both legs.

On the same chains, the APR-enabled `TermProduct` also supports a programmatic `ExactAprQuote` for wallet-funded, full-fill loans on zero-fee markets. The quote binds principal, APR, tenor, and expiry in the existing product domain. At execution the product derives the maturity units from principal plus rounded-up simple interest, chooses valid native prices that sum to the signed cashflows, and executes the legs in one transaction. Both legs use the same execution timestamp and market. `previewExactQuote` checks the available split via `eth_call` and exact fills emit their own event.

An ask posts `ceil(units × collateralPerUnitWad / 10^18)` raw collateral units per fill, with checked uint128 cap accounting. Each fill rounds independently, so total collateral can be up to one raw unit per additional fill above rounding the aggregate once. The collateral cap measures total posted over the quote’s life, including collateral withdrawn following settlement. An over-allocated amount belongs to the borrower’s native position. Insufficient collateral at the execution oracle price reverts the entire fill.

## Authorization and settlement

Midnight authorization is broad at the core. Review the specific TermProduct address before authorizing it. This implementation uses its authorization for the exact `supplyCollateral` and `take` paths. It exposes no generic calls, admin, upgrade, or custody interface. The caller is the bound taker. The core receives the maker’s signature, complete offer and taker through its ratifier hook. The product recomputes the exact offer including full configuration, maturity, group, fees, receivers and callback fields. It checks the active digest and taker and rejects a direct native take outside its fill context. Its non-reentrant fill clears that context, resets transient approvals and verifies exact token deltas. Opposite-side position checks enforce pure origination.

| Actor                                            | Midnight authorization                             | Token allowance                    | Native position                 |
| ------------------------------------------------ | -------------------------------------------------- | ---------------------------------- | ------------------------------- |
| Wallet-funded bid lender                         | TermProduct ratifier                               | USDC to Midnight                   | Credit                          |
| Blue-funded bid lender                           | TermProduct ratifier                               | Loan token to Blue for supply      | Blue supply and Midnight credit |
| Bid borrower                                     | TermProduct as take caller and collateral supplier | Selected collateral to TermProduct | Debt and collateral             |
| Ask borrower                                     | TermProduct ratifier and collateral supplier       | collateral tokens to TermProduct   | Debt and collateral             |
| Ask lender                                       | TermProduct as take caller                         | USDC to TermProduct                | Credit                          |
| Native repayer/liquidator                        | Own wallet pays directly                           | USDC to Midnight                   | Repayment or collateral seizure |
| Lender redemption/borrower collateral withdrawal | Own wallet acts directly                           | None                               | Existing position               |

### Bid sequence

```mermaid
sequenceDiagram
    participant L as Lender maker
    participant T as Borrower taker
    participant P as TermProduct
    participant M as Midnight
    L->>M: Authorize product and approve USDC
    T->>P: Fill units, collateral and minimum proceeds
    P->>M: Touch execution maturity
    P->>T: Pull approved collateral
    P->>M: Supply collateral for borrower
    P->>M: Take wallet-funded buy offer
    M->>P: Ratify quote and exact offer
    M->>L: Pull USDC and credit units
    M->>T: Send net proceeds and record debt
    P-->>T: Filled event and settled amounts
```

### Ask sequence

```mermaid
sequenceDiagram
    participant B as Borrower maker
    participant L as Lender taker
    participant P as TermProduct
    participant M as Midnight
    B->>P: Approve collateral tokens for signed collateral terms
    L->>P: Fill units and maximum cost
    P->>M: Touch execution maturity
    P->>B: Pull rounded collateral tokens under signed cap
    P->>M: Supply collateral tokens for borrower
    P->>L: Pull exact loan token payment
    P->>M: Take callback-free sell offer
    M->>P: Ratify and pull approved payment
    M->>B: Send net proceeds and record debt
    M-->>L: Credit units
    P-->>L: Filled event and settled amounts
```

### Blue-funded bid

The deployment fixes the official chain-specific callback factory. The signed maker and salt identify the registered callback, and the signed `blueMarketId` binds the canonical Blue parameters. The product reconstructs and ratifies both callback fields. It verifies that the Blue loan token matches the resolved Midnight loan token. During the same fill transaction, Midnight invokes the callback and the callback withdraws the exact buyer assets from its Blue supply position. The borrower receives the proceeds and the lender receives Midnight credit. The product verifies the unchanged lender wallet balance and reconciles the core’s, borrower’s and product’s loan-token deltas.

The book reads the official callback’s `buyerAssetsBound` at the quote snapshot and applies the remaining maker cap. The callback bound includes accrued Blue interest and limits withdrawals to available liquidity. Open quotes retain separate budgets even when they share one funding position. [Morpho callback documentation](https://docs.morpho.org/developers/midnight/concepts/callbacks/)

Portfolio Positions shows one Morpho Blue supply row per funded callback and Blue market. `GET /blue-funding-sources?chainId=<id>&wallet=<address>` returns each factory, market and salt with its linked `quotes`, including archived bids. Each quote includes its digest, product, trading market ID, collateral symbol and tenor. The browser reads callback shares and accrued market state at one block per Blue market and counts each balance once in Total lent.

For Blue deposits, Maturity counts distinct signed trading market IDs. The tooltip lists the unique tenors per market. Matched credit appears under its Midnight market ID. The deposit row does not fetch individual fill histories.

Only open bids reserve the deposit. On initial load the portfolio starts deployment verification, reservation checks and read-only withdrawal simulations in parallel as soon as funding sources are known. It shows a placeholder in the action cell during the initial check. Once balances and books arrive, only eligible deposits refresh every 20 seconds while the page is visible. Preview requests are scoped by chain, deployment, product, wallet, market, factory and salt. The dialog immediately accepts a successful, valid preview less than 30 seconds old if the callback and shares match the portfolio. Otherwise it waits for a fresh check before enabling confirmation. Confirmation repeats the reservation and simulation checks with the reviewed recipient, callback and share count.

Midnight positions retain their own maturities and show the position's effective fixed APR from the [Morpho positions API](https://docs.morpho.org/api/midnight/positions/list-positions/). Local positions and the indexer fallback derive APR from settled units and the wallet side's actual payment or proceeds when there is a single recorded fill. Missing APR displays as **Unavailable**.

### Blue quote reservations

`GET /reserved?deployment=<id>&wallet=<maker>&side=bid&funding=blue&blueMarket=<marketId>` returns `withdrawable`, `reserved`, `availableToQuote`, a block `snapshot`, and `positions` grouped by callback salt. Amounts are strings in loan-token base units. Each position includes its `salt`, `callback`, `blueMarketId`, and the same three amounts. Without a salt, positions are discovered from stored quotes, including closed quotes with funds left in Blue. Add `salt=<bytes32>` to read one specific funding position directly from RPC even when no quote has been stored. An optional `tenor=<seconds>` selects the capacity-check maturity; it defaults to the deployment's first supported tenor. The existing wallet-funded request and its `{ reserved }` response are unchanged.

Reservations sum the on-chain remaining budgets of unexpired, uncancelled Blue bids across configured products and tenors sharing the chain, Blue contract, factory, maker, market, and callback salt. Future quotes also reserve funds. All chain reads for a Blue accounting response use one block; stale snapshots and RPC failures fail closed. Available funds are `max(0, withdrawable - reserved)`. A confirmed fill lowers both the Blue funding capacity and the order's remaining reservation; no separate local balance deduction is made. Cancellation and expiry release the unfilled reservation.

Blue quote publication checks capacity and persists the quote under a per-funding-position lock shared across products in the server process. Duplicate publication remains idempotent. Run one publishing server for a quote-store set; multiple publishing processes require a shared transactional lock/store. These are order-book reservations, not an on-chain lock on funds: external withdrawals and Blue liquidity changes can still make orders unfillable, and settlement remains authoritative.

The limit and market lend confirmations offer two funding-source cards: Wallet shows the wallet balance, and Blue shows the selected deposit's unreserved amount available to quote. The lend limit ticket shows Wallet and Blue funding cards as its first field, including the wallet balance and selected Blue deposit’s unreserved funds. The selected source determines funding validation and is carried into quote review. Each picker uses its own radio group so the ticket and review do not interfere. Insufficient funding keeps review disabled and shows an error alert directly above the review button, while the amount input retains its normal styling. The order tickets do not show funding dropdowns. Confirmation enables submission only when the selected source can cover the reviewed amount. Choosing Wallet for a lend limit confirms a loan-token supply into the selected Blue market on behalf of the maker/salt callback, then signs and publishes a Blue-backed bid. The callback is created through the official factory when needed. The app checks unreserved wallet funds, approves Blue, simulates the supply, rejects zero-share deposits, waits for confirmation, and rechecks Blue capacity before publication. Retries reuse available funding for that salt and deposit only the shortfall. Blue share rounding can lower the signed cap by at most one loan-token base unit, keeping the wallet debit within the reviewed amount. Larger capacity deficits fail closed. Confirmed deposits remain in Blue if signing or publication fails; balances refresh on failure too. Cancellation and expiry leave unused funds earning variable Blue interest until withdrawn. Existing wallet-backed quotes retain their original settlement behavior. Blue-funded limits use existing unreserved Blue funds without depositing from the wallet. When multiple Blue deposits are known, the app selects the one with the largest available balance. Whole-position withdrawals through the app are blocked while any quote sharing that position remains reserved.

For a market lend from Blue, the app rechecks the selected callback's unreserved balance, withdraws only the reviewed maximum payment to the wallet, waits for confirmation, then submits the normal fill. The review explains that these are separate transactions: a failed fill leaves withdrawn funds in the wallet. The fill also rechecks wallet-quote reservations before spending. The source selector does not change the market price or the reviewed payment limit.

### Maturity settlement

```mermaid
sequenceDiagram
    participant B as Borrower
    participant C as Midnight
    participant L as Lender
    participant Q as Liquidator
    alt Borrower repays
        B->>C: Repay debt units in the corresponding market
        B->>C: Withdraw collateral within health limits
    else Outstanding and past maturity
        Q->>C: Submit post-maturity liquidation
        C-->>Q: Seize collateral with native ramp
    end
    L->>C: Withdraw adjusted credit up to available liquidity
```

Maturity alone moves no funds. Redemption requires withdrawable liquidity in the relevant market. Health liquidation is available whenever the position is unhealthy. Post-maturity liquidation begins strictly after maturity, applies to outstanding debt at any health, and ramps the incentive over one hour. A liquidator must submit a transaction.

### Morpho GraphQL cache

The browser reads its ordered market list from [markets.ts](../apps/web/src/config/markets.ts). Deployment responses annotate matching entries. The quote server retains `POST /morpho/graphql` for other consumers. This endpoint accepts only the app's Blue-market read query for Ethereum and Base. Successful responses are cached by normalized chain and pagination variables for five minutes, with identical in-flight requests sharing one upstream call. The cache is bounded to 128 pages.

The backend process shares a rolling budget of 900 upstream requests per minute across all deployments, below the stated 1,000-request limit. Upstream 429 responses pause requests across cache keys according to `Retry-After` (60 seconds if absent). Cached successful responses remain available if a refresh fails or is rate limited, with a minimum 30-second retry backoff; failures never replace cached data. Responses expose `x-morpho-cache: hit`, `miss`, or `stale` for diagnostics. A cold rate-limited request receives HTTP 429 and a `Retry-After` header.

The cache and request budget live in server memory. Multiple backend processes would need shared storage and rate-limit coordination to enforce one deployment-wide budget.

### RPC read batching and development adapters

SDK public clients, wallet read clients, and Wagmi use deployless Multicall3 to group compatible contract reads within an 8 ms window, with a 4 KiB calldata budget. Independent JSON-RPC reads share HTTP batches of up to 20 requests. Block snapshots remain separate, failed contract calls retain their individual errors, and viem keeps state-changing simulations outside the read multicall. Wallet signatures and transaction submissions retain their individual authorization paths.

The development gateway accepts bounded batches of 1–100 allowlisted read methods and forwards them to Anvil as one JSON-RPC batch. Writes and signing are rejected inside a batch. Vite's local RPC adapter also supports gateways started before batching was added: it forwards individual validated reads when native batch support is unavailable, preserving each request ID, per-call errors, and origin checks. This allows the frontend to start batching without resetting an existing fork.

Vite serves the same GraphQL cache handler as the order-book server before its API proxy. An existing fork gateway that predates `/morpho/graphql` therefore cannot route the catalog request through the deployment-selection gate and return the misleading HTTP 400 “Choose a deployment” error. This development adapter updates with Vite; production continues to use the order-book endpoint.

Wallet-funded borrower publication reserves each open quote's remaining collateral
cap (`maxCollateral - collateralPosted`), across tenors and books. `GET /reserved` returns
`reserved` for the selected token/spender allowance, `balanceReserved` across all
spenders sharing that chain/token/wallet, and the block-pinned balance, allowance
and `availableToQuote`. Wallet bids consuming the same token also contribute to
that wallet balance commitment. Cancelled, exhausted, expired and escrow-backed
quotes do not reserve wallet collateral. Duplicate product/digest entries count
once. Separate spenders never share allowance requirements.

Both borrow entry points show committed, available and new collateral. Submission
refreshes funding and approves the new amount plus the selected spender's existing
commitments only when the existing allowance is insufficient. Borrow publication
checks combined balance and allowance under a per-chain/token/wallet lock, then
rechecks if the chain block changed before admission. Parallel tabs can still
race approvals (a delayed ERC20 approval can overwrite a newer allowance) or receive a publication rejection; refreshing and retrying is
required, rather than silently admitting an underfunded quote. Idempotent replays
do not reserve funds twice. This lock is process-local: run one publishing server
for every set of books sharing wallet funding, or introduce a shared transactional
admission lock before running multiple writers. External transfers, approvals,
previously signed off-book quotes and chain reorganizations can still invalidate
funding after admission; settlement remains authoritative. No funds are locked
on chain by these reservations.

The publishing server runs expiry cleanup on startup and every 60 seconds
(`BOOK_CLEANUP_INTERVAL_MS` overrides the interval), stopping its timer when the
server closes. Sweeps do not overlap. Cleanup reads a fresh chain snapshot and
archives only when chain time is strictly greater than quote expiry; unavailable
or stale chains defer cleanup for that book without blocking other books.
Active listings, fill review and wallet reservations filter expired quotes even
between sweeps. Cleanup moves expired entries out of the active directory using
a link-before-unlink operation. The archive retains signatures and publication
metadata: digest lookup, order/fill history and idempotent publication still work
after restart. Startup and backwards chain-time changes restore unexpired archive
entries to the active directory. A crash between links leaves harmless duplicate
references, deduplicated by digest. Temporary balance, allowance or health failures
never trigger archival or cancellation; fill review skips those quotes and can
select them again when funding/health recovers. Expiry cleanup sends no on-chain
transactions and requires no maker signature.

Portfolio positions form one list across the connected network's products, keyed
by chain/core/native market to avoid counting the same native wallet position
again through a second product. Empty balances are omitted. Loan asset and
collateral asset filters apply to both flat position and quote lists. Positions
sort by canonical maturity (soonest first) or opening (newest first); quotes sort
by publication receipt time, expiry or rolling tenor. A pending quote's tenor is
shown as days after fill, never as an already-open loan's maturity.

Position `openedAt` is the first observed wallet execution in the native market.
Envio already persists `WalletMarket.firstFillTimestamp` from the Filled log's
block timestamp for both maker and taker, and stores canonical maturity alongside
it. The position API reads those records and supplements them with RPC log/block
reads for index lag or local forks without an indexer. It never substitutes quote
publication time or browser time. Multiple fills retain the earliest observed
opening; this is historical participation, not a reconstructed close/reopen
lifecycle. Sources indexed from after an earlier fill cannot recover that earlier
opening without backfill. Dates persist/reconstruct after browser/server reload;
missing authoritative metadata remains Unknown.

USD valuation requests only deduplicated loan/collateral assets present in actual
positions, using Morpho Read API `/v0/tokens/{chainId}:{address}/price` and token
metadata. Fork addresses map to their canonical source network. Up to four asset
requests run concurrently, results cache for one minute, and provider timestamps
older than 15 minutes are rejected. Valuations use `0.00` when pricing data or
consistent token decimals are missing. Stablecoin values use the same price feed.
Integer amounts remain exact through decimal scaling before display conversion.
The positions table rounds collateral amounts for display and shows the exact
token balance on hover.

For fixed positions, Amount shows principal when the source can attribute it
to the open balance. Maturity shows the date and current credit or debt. The
Morpho positions API supplies the average cost basis of the open position. On
local forks and in the indexer fallback, principal comes from a single settled
fill when its units match the current balance. A web app connected to an older
local fork gateway can recover missing position fields from the gateway's fill
history. When principal is unavailable, Amount labels the displayed balance
as the amount at maturity.

Total lent combines fixed lending principal with the current Morpho Blue
supply balances, valued in USD. It displays as unavailable if a required
principal, supply balance, or price is missing.

USD estimates supplement token balances. Each borrow position's liquidation
health still uses its own market oracle and LLTV. The overview's cumulative health
factor is an informational ratio of summed oracle-derived borrowing capacity in
USD to summed debt in USD, excluding lender credit. Its tooltip explains that
markets liquidate independently; it does not imply portfolio-wide collateral
netting. Missing pricing or oracle data makes this ratio unavailable.

### Lending rate comparison

Market lend amounts are total payment budgets, including execution fees. The UI derives debt units with the SDK's exact settlement rounding and caps spending by the selected funding source and native quote capacity. A full-cap payment preserves all remaining native units; maturity credit and net expected interest are outputs. Current fills select a single quote; the displayed effective fixed APY annualizes that execution's credit/payment ratio, not a fabricated multi-quote weighted rate. Limit-order APY is indicative until fill.

The Blue supply benchmark uses the exact selected Blue market and source chain. The primary path reads fresh Morpho Read API market params/state and indexed-block timestamp, then uses `@morpho-org/blue-sdk` to calculate end-of-interval native supply APY at the API state timestamp, following Morpho's indexed-state recipe without double accrual. No trailing APY average is substituted. A six-second API timeout, unavailable/invalid/stale state, or unsupported market falls back to RPC. RPC verifies chain and market identity, pins params/state/IRM reads to one block, verifies the IRM interval-average borrow rate against the SDK, accrues once, and calculates end-of-interval supply APY including utilization and protocol fee. Unsupported/inconsistent IRMs fail closed for presentation. Unknown rates display unavailable, not zero. Rates exclude rewards and are indicative, not future-yield guarantees.

The UI caches/revalidates benchmarks every minute and identifies source/block time; quotes may fill later at a different rate. Local forks map API reads to their canonical chain but RPC fallback reads the local fork and is labelled accordingly. Block-pinned RPC fallback is read-only and does not advance or reset the fork. Morpho's current calculation and APY conventions are documented at https://docs.morpho.org/developers/blue/tutorials/get-data/ and https://docs.morpho.org/learn/concepts/blue/irm/.
