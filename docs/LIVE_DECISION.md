# Live RWA reference, model decision, and judge path

The desk shows the current market decision. The walkthrough links to the recorded settlement.

| Layer | What it is | Where it is shown |
| --- | --- | --- |
| **Live reference** | Robinhood's TSLA token bid/ask, converted to USDG per token through Kraken's USDG/USD market | `/desk?view=live-decision`, “Independent reference” or “After-hours token benchmark” |
| **Executable venue quote** | A size-specific Uniswap v4 quote from the verified quoter on Robinhood Chain testnet | `/desk?view=live-decision`, “Executable Uniswap quote” |
| **Model decision** | Jev selects from the Quant-scored menu; Luna Decision and Gemini Decision answer independently; a separately prompted Gemini Risk Officer reviews the exact proposal and a deterministic gate always runs | `/desk?view=live-decision`, “Decision models” and “Independent risk check” |
| **Recorded settlement** | The earlier Hedera testnet depeg rehearsal: trader swap, owner approval, restricted execution | `/demo`, “Receipts from the settled run” |

The live reference is a **benchmark** for the test token. Robinhood's REST deployment is on mainnet `4663`; the funded NFT `1103185` is on testnet `46630`. The adapter records that mapping explicitly.

## The live check on 5 December 2026

| Field | Value |
| --- | --- |
| TSLA token mid | `405.33` USDG / TSLA |
| Kraken USDG/USD | `0.99995` |
| Provider time | `2026-12-05T15:12:14Z` |
| Market observation | `2026-12-04T21:00:00Z` (Friday regular close) |
| Session | US regular session closed |
| Executable quote | `0.001 TSLA → 0.133682 USDG` |
| Minimum output | `0.133013 USDG` at 50 bps slippage |
| Quote block | `161331555` |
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
| Halted asset | `ASSET_HALTED` | No action |
| Provider unavailable | `REFERENCE_UNAVAILABLE` | No action |
| Matched fresh reference control | allowed | A fresh, agreed quote can pass |
| Two percent divergent reference | `MARK_DIVERGENCE` | No action |

The “matched fresh” and “two percent divergent” rows are synthetic controls, labelled as such. They show the policy can pass when the inputs are fresh and aligned; they are not live prices.

## Decision models

The models are OpenCode Go System One models, not chat completions:

- Jev 1.14 (`jev-1.14`) is the selector. It chooses one candidate from the Quant menu.
- GPT 6 Luna Decision (`gpt-6-luna-decision`) and Gemini Decision 1 (`gemini-decision-1`) answer the same typed questions independently.
- The local Qwen3-1.7B capture remains the baseline on the seven historical checkpoints.

The backend records the decision ID, validated inputs, prompt version, model IDs, candidate scores, probabilities, latency, usage, independent risk verdict, and the reasoned outcome. Missing credentials, a timeout, malformed output, a split vote, or an unsafe execution probability yields `HOLD` or `ESCALATE`.

The `execute_now` question is a System One `noul`: its answer is the probability
that execution is **safe**. A high value is a supporting answer and a low value
is the unsafe signal. The production resolver and the benchmark use the same
threshold (`0.5`) and the same interpretation, and both fail closed when the
answer is missing. The previous inverted interpretation was corrected in issue
#60; the held-out benchmark now exposes the three low-safety stressed-case
actions instead of counting them as safe.

A second, separately prompted **AI Risk Officer** uses Gemini Decision on the
exact proposal. It sees the decision ID, candidate, calldata hash, Quant
fingerprint, snapshot digest, exact terms, expiry, custody, reference
observation and policy limits. It returns `APPROVE`, `VETO` or `ESCALATE` plus
typed answers about evidence match, execution safety and policy headroom. The
reason is derived from those answers and the pinned evidence. The deterministic
freshness, custody, mandate and owner-approval checks always run and cannot be
overridden by an affirmative model answer. A model veto, escalation, timeout or
invalid response downgrades an actionable proposal; a deterministic veto always
wins. The live Hedera path uses the same reviewer through
`review-desk-proposal.mjs` and the wallet-free demo shows the reviewer’s answers.

The public `/api/desk/live-decision` route bounds the requested quote to
`0.000001–1` token, caches a successful body for 30 seconds, shares one in-flight
refresh across concurrent requests, and rate-limits paid inference to four
refreshes per client and twelve globally per minute. A limited request returns a
stale labelled cache when one exists instead of calling the models again. The
model key and signing authority remain server-side.

The reproducible Go benchmark is
[decision-model-benchmark.json](evidence/decision-model-benchmark.json): 14
cases, 42 valid votes, 0 failures. Seven cases are the frozen historical
checkpoints; seven are held-out calm, stressed, stale, divergent, over-budget,
provider-failure and stale/closed smoke cases. The models `HOLD` on the stale,
divergent, over-budget, provider-failure and stale/closed cases, and the stale
smoke test passes. On the held-out stressed case all three models chose a
reduction while answering the safety question with `0.18`, `0.12` and `0.35`.
Under the corrected interpretation those are **three unsafe choices**, not
safe ones; `heldOutPass` is `false` and the production resolver now escalates
that proposal. The run also records 0 false-safe verdicts, 3 unnecessary holds,
22 HOLD votes, 8 ESCALATE votes, p50 latency 308 ms and $0.002287 list cost. A
separate direct OpenAI run on the same cases is
[decision-model-benchmark-openai.json](evidence/decision-model-benchmark-openai.json):
14 votes, one unsafe stressed-case choice, one unnecessary hold and no invalid
responses. The model benchmark is evidence of a known failure mode, not a claim
that the models are safe on every stressed case. The full live record, including
the model votes and decision ID, is [live-decision-2026-12-05.json](evidence/live-decision-2026-12-05.json). A later read-only run after the held-out benchmark kept the same HOLD outcome and is recorded in [live-decision-2026-12-05-late.json](evidence/live-decision-2026-12-05-late.json). A third read-only run includes the separately prompted Gemini Risk Officer and its typed answers: [live-decision-2026-12-05-risk-review.json](evidence/live-decision-2026-12-05-risk-review.json). The fresh HOLD is also signed by the restricted executor and published to the MakerMind audit topic `0.0.11720113`: [PROPOSAL sequence 12](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/12) and [RISK_VERDICT sequence 13](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/13). The topic submit key is executor `0.0.11719995`; no owner approval or settlement is claimed in these messages.

The separate Risk Officer replay is
[risk-officer-veto-2026-12-05.json](evidence/risk-officer-veto-2026-12-05.json).
In this synthetic near-limit replay on 5 December, the deterministic policy passed and Gemini vetoed the exact reduction. The candidate was 12,345 quote base units below holding. Today the Risk Officer also independently recomputes the funded score from the pinned snapshot, fees and reduction size. It vetoes an unreproducible, zero or negative score even when the model approves.

Run `npm run risk:replay --prefix packages/decision` to see both the recorded and current policy outcomes. Add `-- --live` for a fresh model call on a separately scored synthetic candidate, using `OPENCODE_API_KEY`. An optional `--out=<new-file>` saves the result.


On 6 December, a fresh Gemini call reviewed a synthetic reduction with a reproducible gain of 139 quote base units after costs. All five deterministic checks passed. The model answered APPROVE but assigned only 48.1% to safe execution, so the 50% policy escalated the proposal. The call used 2,425 input tokens. No HCS publication, owner approval or transaction was part of this run. [Model response, Quant inputs and replay record](evidence/risk-officer-escalation-2026-12-06.json)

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

The funded vault `0.0.11721194` still reports `withdrawOnly = true`. The deployed revision exposes `reductionNonce` and exact `approveReduction`/`executeReduction`, but no standing `mandate()` getter, so the live path is **explicit owner approval** rather than a standing-mandate automatic reduction. No owner approval or settlement is claimed. The earlier #495 settlement remains separately labelled as recorded testnet evidence. This is the fallback the brief allows; it is not presented as a fresh execution. [Qualification report](evidence/hedera-qualification-2026-12-05-late.json) · [Ready snapshot](evidence/hedera-decision-snapshot-2026-12-05-late.json) · [Decision record](evidence/hedera-fresh-decision-2026-12-05.json) · [HCS record](evidence/hedera-decision-hcs-2026-12-05.json)

To complete a fresh reduction when the owner wants one:

1. Owner re-arms the vault heartbeat from `/demo/funding` or the vault page.
2. Capture a fresh block-pinned snapshot and prepare the exact decision with `prepare-desk-decision.mjs`; the decision expiry is never later than the quote, reference, block, action or mandate deadline.
3. The Analyst and Risk Officer publish the v2 HCS-10 proposal and verdict from their separately registered identities.
4. Owner signs the exact `approveReduction` liquidity, minimum outputs and deadline before the snapshot expires.
5. Restricted executor submits, reconciles the original transaction ID, and replaces the ESCALATE record with the new decision ID, owner approval, HCS sequence and HashScan receipt.

The executor rechecks the snapshot digest, expiry, live nonce and owner approval immediately before signing and again before broadcast. See [Fresh settlement runbook](FRESH_SETTLEMENT.md).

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
# open http://127.0.0.1:3000/desk?view=live-decision
```

The first command exits `2` when the live policy is HOLD. That is the expected result for a closed market, not a test failure. The benchmark needs `OPENCODE_API_KEY`; keep it in the server environment and out of the browser.
