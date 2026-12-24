# Morpho Midnight Excalidraw diagrams

Open [morpho-midnight.excalidraw](morpho-midnight.excalidraw) in Excalidraw using **Open**, or drag the file onto the canvas. The combined file has ten named frames. All shapes, labels and arrows are editable; no embedded screenshots or external assets are required.

| Diagram                                                                           | Editable file                                                      |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Architecture: offchain services, onchain contracts and core interactions          | [01-architecture.excalidraw](01-architecture.excalidraw)           |
| Quote signing, publication, reservations and discovery                            | [02-quote-publication.excalidraw](02-quote-publication.excalidraw) |
| Wallet-funded lend bid fill                                                       | [03-wallet-bid-fill.excalidraw](03-wallet-bid-fill.excalidraw)     |
| Borrow ask fill                                                                   | [04-borrow-ask-fill.excalidraw](04-borrow-ask-fill.excalidraw)     |
| Blue-funded bid and official callback                                             | [05-blue-funded-bid.excalidraw](05-blue-funded-bid.excalidraw)     |
| Local fork automatic matching                                                     | [06-local-matching.excalidraw](06-local-matching.excalidraw)       |
| Native repayment, collateral withdrawal, redemption, liquidation and cancellation | [07-native-lifecycle.excalidraw](07-native-lifecycle.excalidraw)   |
| Minimal lender quote creation, matching and borrower consumption                  | [08-lender-flow.excalidraw](08-lender-flow.excalidraw)             |

[Architecture preview (SVG)](architecture-preview.svg)

Blue zones contain offchain clients and services; green zones contain deployed contracts. An offchain wallet lane represents the transaction sender, whose assets and positions are recorded onchain. JSON-RPC is the transport for chain calls. Orange arrows show the synchronous Midnight-to-TermProduct ratifier callback. Dashed paths in the architecture are optional.

The diagrams cover Blue reservations and local matching. Ethereum and Base each have a native Midnight core. The repository configures a live TermProduct on Base only. Each local Anvil fork deploys its own TermProduct on the selected chain. Public market previews use external APIs; executable local quotes settle on the configured Anvil fork. Token transfers and internal native accounting are summarized where needed to keep the sequences readable. Quote-publication validation uses `eth_call`; signing and publishing do not create an onchain order or transfer funds.

Sources:

- [Architecture and accounting](../architecture.md)
- [TermProduct settlement and ratification](../../contracts/src/TermProduct.sol)
- [Native Midnight interface](../../contracts/lib/midnight/src/interfaces/IMidnight.sol)
- [Quote book and live reads](../../apps/orderbook/src/book.ts)
- [HTTP service](../../apps/orderbook/src/server.ts)
- [Matching rules](../../apps/orderbook/src/matching.ts)
- [Local fork and relayer](../../scripts/dev-web-fork.mjs)
- [Blue reservations](../../apps/orderbook/src/blue-reservations.ts)
- [Indexer and history](../../apps/indexer/README.md)

Validation: all eleven Excalidraw files parse as version-2 native scenes, with unique element IDs, valid text bindings and frame references, and nonnegative element dimensions. No application code was changed.

[Minimal end-to-end quoting flow](09-e2e-quoting-flow.excalidraw): borrower and lender → shared book → match → submit → TermProduct → Midnight → positions.

[Quoting plus loan lifecycle](10-e2e-loan-lifecycle.excalidraw): copy of the abstract flow with repayment, lender redemption and liquidation.
