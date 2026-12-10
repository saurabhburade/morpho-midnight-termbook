# Example replay

This record comes from a successful local Anvil replay on signing chain ID 31337. The deploy and all transaction hashes identify local fork activity. Run `pnpm demo:fork` to reproduce the book, full receipts with logs, decoded fill and native lifecycle events, and balance deltas in `artifacts/demo/replay.json`.

## Opening book

| Side |   Tenor | Tick | Unit price | Maker budget | Status |
| ---- | ------: | ---: | ---------: | -----------: | ------ |
| BIDS | 90 days | 4300 |  0.9903233 | 100,000 USDC | active |
| ASKS | 90 days | 4304 |   0.990513 |   7,000 USDC | active |

The bid expired six hours after signing. The second borrower filled it in hour five and still received the full 90 days.

## Fills and native settlement

| Fill            | Execution timestamp | Maturity timestamp | Debt and credit units, raw | Maker-side USDC | Remaining maker USDC |
| --------------- | ------------------: | -----------------: | -------------------------: | --------------: | -------------------: |
| Borrow ask      |          1796887626 |         1804663626 |              4,000,000,000 |       3,962.052 |            3,037.948 |
| Bid, borrower 1 |          1796887627 |         1804663627 |             40,390,850,140 |          40,000 |               60,000 |
| Bid, borrower 2 |          1796905625 |         1804681625 |             35,341,993,873 |          35,000 |               25,000 |

Both bid fills shared group `0xe1d4e77358999b49f27b98b41202ddeed1e007ce44982f4e60793973a14f90ac`. The residual 25,000 USDC remained in the budget and became unfillable after expiry.

| Operation                 | Maturity market                                                      | Transaction hash                                                     |
| ------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Borrow ask                | `0x481bc5528061ef1fe7c388a131dc9aa0b26466a5bf020c15f0dda0f3b4f6a750` | `0x42ff5504b00c32f08e49940c4a2bfa72475302b2777b3ea3669170d093f57feb` |
| First bid fill            | `0x7c6b1c606df8dc01fc2cba0cebd9fb95d1fee44aa2fa51ec0f50c2a908e2d0fe` | `0x9b77bac456c03e7828b7dd2b08b62362ab2699eeb1046837721aef4228714c31` |
| Second bid fill           | `0x5aa103ce6ca0528670b1cc4878a43a5c22974096c0bb8dc46cff51f6a5ab3759` | `0xcc9eef731ad30ce4a5f5ce2eee27e97c5b551e4fb5916ace4331e05916659ae0` |
| Repay                     | `0x7c6b1c606df8dc01fc2cba0cebd9fb95d1fee44aa2fa51ec0f50c2a908e2d0fe` | `0x2003d731ce3042b075e8ae620890bbb29cf6a32f8a1e47641e1f90b9379bebdd` |
| Redeem                    | `0x7c6b1c606df8dc01fc2cba0cebd9fb95d1fee44aa2fa51ec0f50c2a908e2d0fe` | `0xf45385e8f42d4507945d2d635a4a1e543fe0f64377111d776b5b6ec6744ba2e6` |
| Post-maturity liquidation | `0x5aa103ce6ca0528670b1cc4878a43a5c22974096c0bb8dc46cff51f6a5ab3759` | `0xc9f927ade68c49090f4a084ca97e6cd339290c0b43b5823e4c644d60311a7471` |

The first borrower repaid 40,390.85014 USDC at maturity. The lender redeemed that amount and the borrower withdrew the posted WETH. The second borrower remained healthy and unpaid at its later maturity. The simulation was rejected at the boundary and succeeded one second after. The submitted liquidation repaid 35,341.993873 USDC and seized 23.833408897613176911 WETH. The first market’s position and liquidity stayed unchanged during the second market’s liquidation.

## Same-block fill race

Both transactions landed in block 26598350 and competed for a fresh 4,000 USDC cap.

| Receipt  | Transaction hash                                                     |
| -------- | -------------------------------------------------------------------- |
| success  | `0xc75aa250c9c1ce181c687f5a0fee8191b64e2e07423ef0b10289adacc41ed442` |
| reverted | `0x5e89c2447fbd5b69c14a79eb2fc396bafdaaf75c5604dd26c9e6f94c92942b64` |

The book returned one fill, zero remaining assets and an exhausted quote. The reverted transaction emitted no logs.
