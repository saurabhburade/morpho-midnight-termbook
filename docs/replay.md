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

Both bid fills shared group `0x649124c0261452373d6a47adadeccb2aaa372958a545df02683d9994e825ade7`. The residual 25,000 USDC remained in the budget and became unfillable after expiry.

| Operation                 | Maturity market                                                      | Transaction hash                                                     |
| ------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Borrow ask                | `0x481bc5528061ef1fe7c388a131dc9aa0b26466a5bf020c15f0dda0f3b4f6a750` | `0xd81e7bb90bb424944f254311baa7c1e09ff33a4cd96b1a520f63ce4cfe4efcb1` |
| First bid fill            | `0x7c6b1c606df8dc01fc2cba0cebd9fb95d1fee44aa2fa51ec0f50c2a908e2d0fe` | `0x4bca82812f477420ef35e1bf4a40878af7a924b3ba08179b518639d5c8541934` |
| Second bid fill           | `0x5aa103ce6ca0528670b1cc4878a43a5c22974096c0bb8dc46cff51f6a5ab3759` | `0x94885859dbd2bb7a6dbb768ecb08808ae75c579588fb519d45745f3bbc9a6695` |
| Repay                     | `0x7c6b1c606df8dc01fc2cba0cebd9fb95d1fee44aa2fa51ec0f50c2a908e2d0fe` | `0x3e0555008ce7367b9e33eda5bda60698ec2283f7a09a3457df66eca882d1d336` |
| Redeem                    | `0x7c6b1c606df8dc01fc2cba0cebd9fb95d1fee44aa2fa51ec0f50c2a908e2d0fe` | `0x3c6ccfe466238d9fa63ce589bc7bb79b4ca63231cd0bdb8defe155e9c0a0f0b0` |
| Post-maturity liquidation | `0x5aa103ce6ca0528670b1cc4878a43a5c22974096c0bb8dc46cff51f6a5ab3759` | `0xccadec1f91f68c1a1aed9146c427493a0ea038a9560ada83afa60237c811923a` |

The first borrower repaid 40,390.85014 USDC at maturity. The lender redeemed that amount and the borrower withdrew the posted WETH. The second borrower remained healthy and unpaid at its later maturity. The simulation was rejected at the boundary and succeeded one second after. The submitted liquidation repaid 35,341.993873 USDC and seized 23.833408897613176911 WETH. The first market’s position and liquidity stayed unchanged during the second market’s liquidation.

## Same-block fill race

Both transactions landed in block 26598350 and competed for a fresh 4,000 USDC cap.

| Receipt  | Transaction hash                                                     |
| -------- | -------------------------------------------------------------------- |
| success  | `0x9edd6c34dc8d682b4f991ef7f135f6589496abe9d4b1f3ef4fe57fbee6c2d3f4` |
| reverted | `0xe64cb5f78bb4acef474a24e15ca5b9e2e41676ca79a98c5486339ceb6a900e2e` |

The book returned one fill, zero remaining assets and an exhausted quote. The reverted transaction emitted no logs.

## Blue-funded bid

The lender supplied 5,000 USDC to the callback's Morpho Blue position. After a one-day advance, withdrawable funding rose from 4,999.999999 USDC to 5,002.089548 USDC. The fill withdrew 1,980.646600 USDC and opened 2,000 fixed-rate credit and debt units. Immediately after the fill, 3,021.442973 USDC was still available from Blue. The lender cancelled the remaining quote and withdrew the remaining supply shares.
