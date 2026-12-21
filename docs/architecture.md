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

Each product connects to one Midnight core and an existing native market template. The constructor checks the template ID and the chosen wrapped collateral. Midnight stores the canonical market under an ID that commits to the chain and every field. The product reads that canonical data and sets the maturity to `block.timestamp + tenor`. A local fork also rebinds `Market.chainId` to its signing chain. Same-timestamp fills aggregate in that native market. The `Filled` event attributes individual fills. [Network specifications](networks.md)

The launch allowlist is 30, 90, and 180 times 86,400 seconds. The deployment constructor installs the policy once. To add a tenor, deploy a new product with the new list. Users authorize it separately and sign quotes for its new EIP-712 domain. Outstanding positions settle directly on Midnight.

## Signed quote

The domain is `Morpho Midnight Term Product`, version `2`, with the connected chain ID and the TermProduct address. OpenZeppelin ECDSA verifies 65-byte EOA signatures and rejects malformed signatures and high-s malleability. The supported signers are EOAs.

| Field                | ABI type | Meaning                                                            |
| -------------------- | -------- | ------------------------------------------------------------------ |
| `maker`              | address  | Quote signer and maker position owner                              |
| `buy`                | bool     | True for lend bid, false for borrow ask                            |
| `tenor`              | uint32   | Lifetime of each fill in seconds                                   |
| `start`, `expiry`    | uint64   | Inclusive execution timestamp window                               |
| `tick`               | uint16   | Exact signed grid price                                            |
| `maxAssets`          | uint128  | Total maker-side raw USDC budget                                   |
| `continuousFeeCap`   | uint32   | Maximum accepted native continuous fee per second in WAD precision |
| `allowedTaker`       | address  | Zero for open, otherwise a specific caller                         |
| `templateCommitment` | bytes32  | Canonical native market ID                                         |
| `salt`               | bytes32  | Maker-chosen quote identity input                                  |
| `wethPerUnitWad`     | uint128  | WETH wei per debt unit scaled by 10¹⁸                              |
| `maxWeth`            | uint128  | Total WETH wei this ask can post across fills                      |
| `blueMarketId`       | bytes32  | Blue funding market for lend bids. Zero selects wallet funding.    |
| `revolving`          | bool     | Allow a wallet-funded lender to restore redeemed principal         |

The new quote type requires a new product deployment and fresh signatures. Use a separate book directory for the updated deployment.

The group is `keccak256(abi.encode(keccak256("TermProduct.MidnightGroup.v1"), quoteDigest))`. An identical signed payload has the same group. Changing a signed term or salt opens an independent budget. Cancellation sets the native group consumption to `2^128 - 1`. The product reserves that value by capping normal quote budgets at `2^128 - 2`. It uses `maxUnits = 0` and derives remaining assets from `Midnight.consumed`. Cancellation and expiry close future fills. Settlement and collateral obligations from prior fills continue through their own markets.

## Pricing and collateral

For a revolving wallet bid, the group limit is the signed cap plus cumulative restored principal, bounded by the native cancellation sentinel minus one. Consumption remains cumulative. Use `quoteStatus.remaining` for the budget and apply wallet balance and allowance limits separately. A quote can stay open longer than its tenor.

Only the maker can call `redeemAndReplenish(quote, marketId, units)`. Midnight pools credit by lender and market, so the maker selects which quote to credit. The product tracks units and principal per digest and market. A withdrawal restores the floor of remaining principal times redeemed units divided by remaining units. The last redemption recovers the rounding remainder. Interest stays in the wallet. A failed withdrawal rolls back all changes. Direct withdrawals through Midnight bypass this accounting and never restore capacity. After expiry or cancellation use native withdrawal.

Debt and credit units use the raw loan-token scale. Settlement uses the deployed TickLib’s integer prices in WAD precision, tenor-dependent native settlement fee, and native side-specific rounding. A bid floors both transfers, using the tick price for the buyer and tick price minus fee for the seller. An ask ceilings both transfers, using tick price plus fee for the buyer and tick price for the seller. Bid caps measure what the maker pays and ask caps measure what the maker receives. The native core pulls the difference into its settlement fee balance. Zero settlement reverts. A budget or funding remainder that cannot produce positive assets at the live fee and grid is shown as dust.

The optional APR input proposes the lowest accessible tick whose price is at least the target price. The CLI displays the signed price and simple annualized indicated APR using 365 days. Its quoted APR excludes fees and settlement rounding. The onchain bound is a minimum net USDC amount for a bid taker or maximum USDC cost for an ask taker, evaluated on actual settlement. The current market’s tick spacing and continuous fee apply even if an offer was signed earlier.

An ask posts `ceil(units × wethPerUnitWad / 10^18)` WETH wei per fill, with checked uint128 cap accounting. Each fill rounds independently, so total WETH can be up to one wei per additional fill above rounding the aggregate once. The WETH cap measures total posted over the quote’s life, including WETH withdrawn following settlement. An over-allocated amount belongs to the borrower’s native position. Insufficient collateral at the execution oracle price reverts the entire fill.

## Authorization and settlement

Midnight authorization is broad at the core. Review the specific TermProduct address before authorizing it. This implementation uses its authorization for the exact `supplyCollateral` and `take` paths. It exposes no generic calls, admin, upgrade, or custody interface. The caller is the bound taker. The core receives the maker’s signature, complete offer and taker through its ratifier hook. The product recomputes the exact offer including full configuration, maturity, group, fees, receivers and callback fields. It checks the active digest and taker and rejects a direct native take outside its fill context. Its non-reentrant fill clears that context, resets transient approvals and verifies exact token deltas. Opposite-side position checks enforce pure origination.

| Actor                                            | Midnight authorization                             | Token allowance                    | Native position                 |
| ------------------------------------------------ | -------------------------------------------------- | ---------------------------------- | ------------------------------- |
| Wallet-funded bid lender                         | TermProduct ratifier                               | USDC to Midnight                   | Credit                          |
| Blue-funded bid lender                           | TermProduct ratifier                               | Loan token to Blue for supply      | Blue supply and Midnight credit |
| Bid borrower                                     | TermProduct as take caller and collateral supplier | Selected collateral to TermProduct | Debt and collateral             |
| Ask borrower                                     | TermProduct ratifier and collateral supplier       | WETH to TermProduct                | Debt and collateral             |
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
    B->>P: Approve WETH for signed collateral terms
    L->>P: Fill units and maximum cost
    P->>M: Touch execution maturity
    P->>B: Pull rounded WETH under signed cap
    P->>M: Supply WETH for borrower
    P->>L: Pull exact loan token payment
    P->>M: Take callback-free sell offer
    M->>P: Ratify and pull approved payment
    M->>B: Send net proceeds and record debt
    M-->>L: Credit units
    P-->>L: Filled event and settled amounts
```

### Blue-funded bid

The deployment fixes the official chain-specific callback factory. The signed maker and salt identify the registered callback, and the signed `blueMarketId` binds the canonical Blue parameters. The product reconstructs and ratifies both callback fields. It verifies that the Blue loan token matches the Midnight template. During the same fill transaction, Midnight invokes the callback and the callback withdraws the exact buyer assets from its Blue supply position. The borrower receives the proceeds and the lender receives Midnight credit. The product verifies the unchanged lender wallet balance and reconciles the core’s, borrower’s and product’s loan-token deltas.

The book reads the official callback’s `buyerAssetsBound` at the quote snapshot and applies the remaining maker cap. The callback bound includes accrued Blue interest and limits withdrawals to available liquidity. Open quotes retain separate budgets even when they share one funding position. [Morpho callback documentation](https://docs.morpho.org/developers/midnight/concepts/callbacks/)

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
