# Live RWA reference, model decision, and judge path

This is the evidence behind `/demo`. It separates three things that must not be conflated:

| Layer | What it is | Where it is shown |
| --- | --- | --- |
| **Live reference** | Robinhood's TSLA token bid/ask, converted to USDG per token through Kraken's USDG/USD market | `/demo`, “Independent reference” |
| **Executable venue quote** | A size-specific Uniswap v4 quote from the verified quoter on Robinhood Chain testnet | `/demo`, “Executable Uniswap quote” |
| **Model decision** | Jev selects from the Quant-scored menu; Luna Decision and Gemini Decision answer independently; a deterministic Risk Officer can veto | `/demo`, “Decision models” and “Independent risk check” |
| **Recorded settlement** | The earlier Hedera testnet depeg rehearsal: trader swap, owner approval, restricted execution | `/demo`, “Receipts from the settled run” |

The live reference is a **benchmark** for the test token. Robinhood's REST deployment is on mainnet `4663`; the funded NFT `1103185` is on testnet `46630`. The adapter records that mapping explicitly.

## The live check on 5 December 2026

| Field | Value |
| --- | --- |
| TSLA token mid | `405.33` USDG / TSLA |
| Kraken USDG/USD | `0.99995` |
| Provider time | `2026-12-05T13:19:17Z` |
| Market observation | `2026-12-04T21:00:00Z` (Friday regular close) |
| Session | US regular session closed |
| Executable quote | `0.001 TSLA → 0.133682 USDG` |
| Minimum output | `0.133013 USDG` at 50 bps slippage |
| Quote block | `161296939` |
| Quote price | `133.682` USDG / TSLA |
| Price gap | `6701` bps; policy limit `100` bps |
| Decision | **HOLD** |
| Models | Jev `HOLD` 0.97, Luna `HOLD` 1.00, Gemini `HOLD` 0.97 |
| Hedera live position | #530, `4.525154 mmrUSDC` and `4.872416 mmrUSD`, in range |

A refreshed REST response on Saturday does **not** make the Friday close a live observation. The adapter keeps `provider.generatedAt` and `marketObservationAt` separately. The deterministic policy returns `MARKET_CLOSED`; the quote also fails the staleness check and the divergence limit.

## Policy controls

The API returns four controls computed by the same deterministic function:

| Case | Result | Meaning |
| --- | --- | --- |
| Current provider response | `MARKET_CLOSED` | No action |
| Closed equity market | `MARKET_CLOSED` | No action |
| Stale reference feed | `REFERENCE_AGE` | No action |
| Matched fresh reference control | allowed | A fresh, agreed quote can pass |
| Two percent divergent reference | `MARK_DIVERGENCE` | No action |

The “matched fresh” and “two percent divergent” rows are synthetic controls, labelled as such. They show the policy can pass when the inputs are fresh and aligned; they are not live prices.

## Decision models

The models are OpenCode Go System One models, not chat completions:

- Jev 1.14 (`jev-1.14`) is the selector. It chooses one candidate from the Quant menu.
- GPT 6 Luna Decision (`gpt-6-luna-decision`) and Gemini Decision 1 (`gemini-decision-1`) answer the same typed questions independently.
- The local Qwen3-1.7B capture remains the baseline on the seven historical checkpoints.

The backend records the decision ID, validated inputs, prompt version, model IDs, candidate scores, probabilities, latency, usage, independent risk verdict, and the reasoned outcome. Missing credentials, a timeout, malformed output, a split vote, or an unsafe execution probability yields `HOLD` or `ESCALATE`.

The reproducible benchmark is [decision-model-benchmark.json](evidence/decision-model-benchmark.json): 8 cases, 24 valid votes, 0 failures, and all three models `HOLD` on the stale/closed smoke case. Gemini chose `HOLD` on the three USDC depeg checkpoints where Qwen proposed a reduction; the models are more conservative than the local baseline on those frozen inputs. The full live record, including the model votes and decision ID, is [live-decision-2026-12-05.json](evidence/live-decision-2026-12-05.json). The fresh HOLD is also signed by the restricted executor and published to the MakerMind audit topic `0.0.11720113`: [PROPOSAL sequence 12](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/12) and [RISK_VERDICT sequence 13](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/13). The topic submit key is executor `0.0.11719995`; no owner approval or settlement is claimed in these messages.

## Fresh Hedera decision for position #530

The Hedera market gate now qualifies the mock pair as a **labelled benchmark**: mmrUSDC and mmrUSD are mapped at par to Kraken's USDC/USD mid, not presented as real USDC. At the 13:41 UTC read:

| Field | Value |
| --- | --- |
| Market | `hedera-testnet-mmr-stable-v1` |
| Block | `43964432` |
| Independent reference | `0.99985000` USDC/USD from Kraken |
| Pool price | `0.97827423` mmrUSD/mmrUSDC |
| Divergence | `215` bps; policy limit `300` bps |
| Position | #530, `4.525154 mmrUSDC` + `4.872416 mmrUSD`, in range |
| 25% reduction | `56,557,849` liquidity units → about `1.131288 + 1.218104`; score `-24409` versus the benchmark |
| 50% reduction | `113,115,698` liquidity units → about `2.262577 + 2.436208`; score `-48817` |
| Model vote | Jev `HOLD` 0.29, Luna `ESCALATE` 0.76, Gemini `ESCALATE` 0.63 |
| Outcome | **ESCALATE**; no reduction signed |

The market gate passed. The action stopped because the models did not agree on a reduction and the executable price was slightly worse than the benchmark. The restricted executor published the decision to the audit topic: [PROPOSAL sequence 14](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/14) and [RISK_VERDICT sequence 15](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/15), under decision `desk:a8e2386d8d842a10eecf451b278c490c85cfdb3d9c881f0e4c111d24681006e4`.

The funded vault `0.0.11721194` still reports `withdrawOnly = true` and no active standing mandate. No owner approval or settlement is claimed. The earlier #495 settlement remains separately labelled as recorded testnet evidence. This is the fallback the brief allows; it is not presented as a fresh execution. [Qualification report](evidence/hedera-qualification-2026-12-05.json) · [Decision record](evidence/hedera-fresh-decision-2026-12-05.json) · [HCS record](evidence/hedera-decision-hcs-2026-12-05.json)

To complete a fresh reduction when the owner wants one:

1. Owner arms the vault heartbeat from `/demo/funding` or the vault page.
2. Owner signs the exact `approveReduction` liquidity, minimum outputs and deadline.
3. Restricted executor submits and reconciles the receipt.
4. Replace the ESCALATE record with the new decision ID, owner approval, HCS sequence and HashScan receipt.

The demo vault's live position is backed by the mint receipt `0xd8642b5b43a663a4c8ceb7b8968862478c519f7694ae991e67ffbb8c94fb3f92` and is readable without a wallet at [HashScan](https://hashscan.io/testnet/transaction/0xd8642b5b43a663a4c8ceb7b8968862478c519f7694ae991e67ffbb8c94fb3f92).

## Reproduce

```sh
# Live reference + executable quote + policy cases
node packages/decision/reproduce-rwa-reference.mjs 0.001

# Frozen historical cases + stale-price smoke, all three models
node packages/decision/benchmark-decision-models.mjs

# Fresh Hedera #530 market qualification and decision
node packages/decision/qualify-hedera-market.mjs
node packages/decision/build-hedera-hold.mjs

# Publish the fresh Hedera decision to HCS (executor key required)
MAKERMIND_EXECUTOR_ID=0.0.11719995 \
  MAKERMIND_EXECUTOR_KEY=... \
  node packages/decision/publish-hedera-decision-hcs.mjs

# The wallet-free judge screen
npm run next:dev
# open http://127.0.0.1:3000/demo
```

The first command exits `2` when the live policy is HOLD. That is the expected result for a closed market, not a test failure. The benchmark needs `OPENCODE_API_KEY`; keep it in the server environment and out of the browser.
