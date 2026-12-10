# Architecture

```mermaid
flowchart LR
    M[Maker wallet] -->|sign quote| B[Quote book]
    B -->|signed payload and block snapshot| T[Taker CLI]
    B -->|read live status and logs| C[Midnight core]
    T -->|choose quote and send bounded fill| P[TermProduct]
    P -->|touch market, supply collateral, take| C
    C -->|ratify exact offer during fill| P
    C --> D[Credit, debt, collateral and liquidity by market]
    M -->|cancel native group| C
    T -->|repay, withdraw, redeem or liquidate| C
```

The service stores and distributes signed payloads. A caller selects and submits each fill. Balances and allowances can back several quotes at once. Estimates come from one block and describe indicative capacity under its price, fee, and funding state. Router admission is governed independently by Morpho. This product distributes its own quotes through its own book.

## Market and tenor policy

The canonical fixture is the ordered `toMarket` result for template ID `0x7697dbcf69e272e6ee7a2f5d9d6e3984b3c6ad13c71a3bed9ac51dfd06bb20ba`. The product constructor checks the native ID of the returned market, the core address, the canonical domain, and the ordered USDC/WETH assets. Every other risk parameter is captured by the template commitment and installed as immutable configuration. On every fill, the product computes `maturity = block.timestamp + tenor`. The only additional field rebound on a local fork is `Market.chainId`. A block timestamp and a tenor identify one market for this configuration. Same-timestamp fills aggregate in that native market. The `Filled` event attributes individual fills.

The launch allowlist is 30, 90, and 180 times 86,400 seconds. The deployment constructor installs the policy once. To add a tenor, deploy a new product with the new list. Users authorize it separately and sign quotes for its new EIP-712 domain. Outstanding positions settle directly on Midnight.

## Signed quote

The domain is `Morpho Midnight Term Product`, version `1`, with the connected chain ID and the TermProduct address. OpenZeppelin ECDSA verifies 65-byte EOA signatures and rejects malformed signatures and high-s malleability. Version 1 supports EOA signing. ERC-1271 support is outside this version.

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

The group is `keccak256(abi.encode(keccak256("TermProduct.MidnightGroup.v1"), quoteDigest))`. An identical signed payload has the same group. Changing a signed term or salt opens an independent budget. Cancellation sets the native group consumption to `2^128 - 1`. The product reserves that value by capping normal quote budgets at `2^128 - 2`. It uses `maxUnits = 0` and derives remaining assets from `Midnight.consumed`. Cancellation and expiry close future fills. Settlement and collateral obligations from prior fills continue through their own markets.

## Pricing and collateral

Debt and credit units use the raw loan-token scale. Settlement uses the deployed TickLib’s integer prices in WAD precision, tenor-dependent native settlement fee, and native side-specific rounding. A bid floors both transfers, using the tick price for the buyer and tick price minus fee for the seller. An ask ceilings both transfers, using tick price plus fee for the buyer and tick price for the seller. Bid caps measure what the maker pays and ask caps measure what the maker receives. The native core pulls the difference into its settlement fee balance. Zero settlement reverts. A budget or funding remainder that cannot produce positive assets at the live fee and grid is shown as dust.

The optional APR input proposes the lowest accessible tick whose price is at least the target price. The CLI displays the signed price and simple annualized indicated APR using 365 days. Its quoted APR excludes fees and settlement rounding. The onchain bound is a minimum net USDC amount for a bid taker or maximum USDC cost for an ask taker, evaluated on actual settlement. The current market’s tick spacing and continuous fee apply even if an offer was signed earlier.

An ask posts `ceil(units × wethPerUnitWad / 10^18)` WETH wei per fill, with checked uint128 cap accounting. Each fill rounds independently, so total WETH can be up to one wei per additional fill above rounding the aggregate once. The WETH cap measures total posted over the quote’s life, including WETH withdrawn following settlement. An over-allocated amount belongs to the borrower’s native position. Insufficient collateral at the execution oracle price reverts the entire fill.

## Authorization and settlement

Midnight authorization is broad at the core. Review the specific TermProduct address before authorizing it. This implementation uses its authorization for the exact `supplyCollateral` and `take` paths. It exposes no generic calls, admin, upgrade, or custody interface. The caller is the bound taker. The core receives the maker’s signature, complete offer and taker through its ratifier hook. The product recomputes the exact offer including full configuration, maturity, group, fees, receivers and callback fields. It checks the active digest and taker and rejects a direct native take outside its fill context. Its non-reentrant fill clears that context, resets transient approvals and verifies exact token deltas. Opposite-side position checks enforce pure origination.

| Actor                                            | Midnight authorization                             | Token allowance                    | Native position                 |
| ------------------------------------------------ | -------------------------------------------------- | ---------------------------------- | ------------------------------- |
| Bid lender                                       | TermProduct ratifier                               | USDC to Midnight                   | Credit                          |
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
