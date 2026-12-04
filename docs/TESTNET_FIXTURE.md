# SaucerSwap V2 testnet fixture

The team seeded a USDC/tSTOCK pool on Hedera testnet (EVM chain ID `296`) on December 3, 2026. The initial price was set to 1 USDC per tSTOCK for testing. `tSTOCK` is a team-issued mock asset.

| Fixture | Identifier | Evidence |
| --- | --- | --- |
| SaucerSwap V2 pool, 0.30% fee | `0.0.11720262` · `0x1dbb1fcc5fb31758b3acd7b6c5daeadb0b33e275` | [Mirror Node](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11720262) |
| V2 position manager | `0.0.1308184` · `0x000000000000000000000000000000000013f618` | [Mirror Node](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.1308184) |
| Seed position | LP collection `0.0.1310436`, serial `488`, owner `0.0.11720073` | [NFT ownership](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.1310436/nfts/488) · [Mint receipt](https://hashscan.io/testnet/transaction/0x9afde947a3182238adac00572743eeb46183ccbbd409f5aa86b22b5a4c5aaae0) |
| Pool assets | USDC `0.0.429274` and tSTOCK `0.0.11720127`, both with 6 decimals | [USDC](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.429274) · [tSTOCK](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.11720127) |
| Wrapped HBAR references | Wrapper contract `0.0.15057`, HTS token `0.0.15058` | [Wrapper contract](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.15057) · [WHBAR token](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.15058) |

At the seed mint, the pool was at tick `0` and the position held `169187499` liquidity units between ticks `-600` and `600`. The owner started with `20 USDC` and `1,000 tSTOCK` and deposited `5` of each, leaving `15 USDC` and `995 tSTOCK` in the wallet at that checkpoint. HCS topic `0.0.11720113`, sequence `2`, records the same pool, position, tick bounds and deposit amounts. [HCS fixture record](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/2) · [Issue #3](https://github.com/r0bops/MakerMind/issues/3)

## Live custody check

Vault `0.0.11720437` held a separate test position, serial `489`, funded with `0.1 USDC` and `0.1 tSTOCK`. A deliberate out-of-range mint reverted on slippage, with both owner token balances intact. The next mint placed serial `489` in the vault. After revoking the executor, the owner withdrew that NFT using the owner key alone. [Vault](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11720437) · [Reverted mint](https://hashscan.io/testnet/transaction/0x55c38cb57c167cc410b6861e353338c163c19f93c22066e17f7668f8a975a79c) · [Successful mint](https://hashscan.io/testnet/transaction/0x6c4042b9d2d2aaae8b37520f847a233f5252508d552cfe63a601e3dab6c51e4e) · [Revocation](https://hashscan.io/testnet/transaction/0xf0f787a685d434ba04818c01321bc3dbae1b2001ac374f885a2b096ea17b3aaf) · [Owner withdrawal](https://hashscan.io/testnet/transaction/0x52b47b54aa416191f3af8c48efe6fd92b93b3a800ce81c7437c520c46d315ab1) · [Issue #4](https://github.com/r0bops/MakerMind/issues/4)

## Local approval checks

The current source requires owner approval for every mint. The approval number binds the exact token amounts and slippage minima, tick bounds, maximum HBAR fee, and deadline to this vault. The mint recipient is always the vault. The earlier custody deployment predates the numbered approval interface. [Issue #7](https://github.com/r0bops/MakerMind/issues/7)

Run the custody and authorization tests from the repository root.

```sh
forge test --root packages/foundry --match-contract MandateVaultTest -vv
```

## Heartbeat operation

The owner funds the vault with testnet HBAR for scheduled call fees, assigns the executor, and calls `startHeartbeat(timeout)` with a timeout in seconds. The executor calls `heartbeat()` before that deadline. A scheduled check books the next check if the heartbeat is still fresh. When the deadline passes, the vault blocks new mints immediately and still permits the owner to withdraw. The owner must rearm the vault before the executor can take new risk again. [Issue #8](https://github.com/r0bops/MakerMind/issues/8) · [HIP-1215](https://github.com/hiero-ledger/hiero-improvement-proposals/blob/main/HIP/hip-1215.md)

The live test on vault `0.0.11720628` used a 75-second timeout and a temporary executor script. The owner authorized a mint that placed serial `491` in the vault, then approved a second mint. The script submitted one heartbeat and stopped. [Vault](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11720628) · [Numbered mint receipt](https://hashscan.io/testnet/transaction/0xb5f0cd4755650bba97ebe19d7a8829204782b7b92bef30784be3d864932af0ea)

| Live check | Result | Evidence |
| --- | --- | --- |
| Fresh heartbeat | The first schedule ran and the vault booked a follow-up automatically. | [First schedule](https://testnet.mirrornode.hedera.com/api/v1/schedules/0.0.11720639) · [Follow-up booking](https://hashscan.io/testnet/transaction/0xd51b2257c6b77dec41863942f06fec18c00137787679f51d30ecf5308d1a19e8) |
| Stale heartbeat | The follow-up ran, stopped the watchdog, and cleared the pending mint approval. | [Follow-up schedule](https://testnet.mirrornode.hedera.com/api/v1/schedules/0.0.11720659) · [Stale-check receipt](https://hashscan.io/testnet/transaction/0x678e3c6193735b4b12fe6dc5456bce47568a7527027bfcec0347088e7c421cbb) |
| New risk | The executor's second mint reverted with `HeartbeatInactive`. | [Reverted mint](https://hashscan.io/testnet/transaction/0xeaacbf71bcd5bc7d814840f41b2cdcf82322eeccbeb740820a14449e3343dc4d) |
| Owner exit | The owner recovered serial `491` while the vault was in withdraw-only mode. | [Withdrawal](https://hashscan.io/testnet/transaction/0x5c934f320bc840feecba490eedc708976723d0743bc239ae09e8ac9fefd27bb7) |

## Decrease and collect

The owner approves a serial, an exact number of liquidity units to remove, the minimum amount of each token in base units, and a deadline. The executor uses that approval once. In the current source, the vault checks the pair and fee tier, decreases liquidity, and collects to itself in one transaction. `PositionReduced` records the removed and remaining liquidity, the amounts accounted for by the decrease, and the amounts collected. Only the owner can withdraw the idle assets. The NFT and tick bounds stay in place. Collected inventory remains part of the owner's total exposure. [Issue #10](https://github.com/r0bops/MakerMind/issues/10) · [SaucerSwap position manager source](https://github.com/saucerswaplabs/saucerswaplabs-v2-periphery/blob/master/contracts/NonfungiblePositionManager.sol)

A read-only `eth_call` against the deployed manager at block `43897784` simulated removing `1000000` liquidity units from serial `488`. The position went from `169187499` to `168187499` units in the simulation. The ticks stayed at `-600` and `600`, and collection returned `0.029553 USDC` and `0.029553 tSTOCK`. The later signed decision used the replay-selected size and left `67675000` units in serial `488`. [Snapshot block](https://testnet.mirrornode.hedera.com/api/v1/blocks/43897784) · [Decision replay and testnet settlement](DECISION_REPLAY.md)
