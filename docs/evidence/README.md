# Evidence index

All reports below were captured on **5 December 2026** unless a row says otherwise. None contains a private key or an API key.

| File | What it proves | Network |
| --- | --- | --- |
| [rwa-tsla-usdg-2026-12-05.json](rwa-tsla-usdg-2026-12-05.json) | Live Robinhood TSLA/USDG reference, Kraken USDG/USD conversion, executable Uniswap v4 quote, session and policy controls | Reference mainnet `4663`; quote testnet `46630` |
| [live-decision-2026-12-05.json](live-decision-2026-12-05.json) | Three OpenCode Go model votes, Quant scores, independent risk verdict, decision ID | Robinhood testnet + Hedera testnet |
| [live-decision-hcs.json](live-decision-hcs.json) | Signed HOLD proposal and risk verdict, HCS sequences 12 and 13 | Hedera testnet |
| [hedera-trader-0.5-2026-12-05.json](hedera-trader-0.5-2026-12-05.json) | Verified 0.5 mmrUSDC trader swap through the SaucerSwap router; output 0.487947 mmrUSD | Hedera testnet |
| [hedera-qualification-2026-12-05.json](hedera-qualification-2026-12-05.json) | Verified factory, pool, tokens, vault, custody, size-specific quote and Kraken benchmark for #530 | Hedera testnet |
| [hedera-decision-snapshot-2026-12-05.json](hedera-decision-snapshot-2026-12-05.json) | Block-pinned swap, pool, custody, quote and reference evidence with a stable digest | Hedera testnet |
| [hedera-fresh-decision-2026-12-05.json](hedera-fresh-decision-2026-12-05.json) | Jev/Luna/Gemini vote on #530, rejected 25% and 50% reductions, ESCALATE outcome | Hedera testnet |
| [hedera-decision-hcs-2026-12-05.json](hedera-decision-hcs-2026-12-05.json) | Signed Hedera proposal and risk verdict, HCS sequences 14 and 15 | Hedera testnet |
| [decision-model-benchmark.json](decision-model-benchmark.json) | Seven frozen Qwen checkpoints plus a stale/closed smoke case; 24 valid votes, 0 failures | Offline |

The HCS messages are readable through the Mirror Node at `https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/{sequence}` and through [HashScan](https://hashscan.io/testnet/topic/0.0.11720113).

A market-qualified quote is not a settlement. The #530 decision is an ESCALATE; the only funded Hedera settlement in this repository is the earlier #495 recorded run.
