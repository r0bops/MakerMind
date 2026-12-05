# Agent model evaluation prompt

Evaluate the best AI or decision model for each MakerMind agent in `r0bops/MakerMind`. Use `develop` as the integration branch and inspect the working tree before editing. Deliver a reproducible evaluation and recommend the lineup for the first read-only shadow run.

## Project context

MakerMind manages concentrated-liquidity positions. The Analyst proposes actions using market evidence. The deterministic Quant scores feasible actions against holding the same assets after estimated fees and execution costs. A decision model selects a candidate. The Risk Officer independently evaluates the exact proposal and can veto or escalate. The owner retains approval, revocation, and withdrawal rights. A restricted executor rechecks the mandate and approval, submits the authorized action, and reconciles the receipt.

The desk shows public market data, live funded testnet positions, and Hedera vault state. Earlier Hedera testnet liquidity reductions settled on-chain using recorded market inputs and deterministic rules. The default owner lacked an initialized exposure mandate and decision ledger rows in the latest documented read. The next milestone is a read-only decision using fresh, independently validated data.

The proposed demo has two sides on one SaucerSwap V2 testnet pool. A separate, pre-funded team trader makes a small swap. MakerMind reads the finalized swap and current vault state, scores Hold and permitted reductions, and displays the decision and risk verdict. If the owner approves a reduction, the restricted executor submits it. Judges can inspect the trader receipt, exact approval, vault receipt, and HCS audit trail. This evaluation should establish whether the decision is defensible before the team attempts that settlement.

## Existing evaluation and sources

- A fresh local CPU run using llama.cpp and `Qwen3-1.7B-Q4_K_M` reproduced the saved candidate choices and verdicts across all seven USDC depeg and HIMS squeeze checkpoints. It proposed a 50% reduction every time. The Risk Officer vetoed all three USDC proposals and two of four HIMS proposals. The replay simulated two HIMS fills. This is a reproducible baseline with limited decision variety.
- Start with GPT‑6 Luna, model ID `gpt-6-luna`, for the hosted Analyst comparison and TypeSafe Jev Choice for candidate selection. Hosted tests use `OPENAI_API_KEY` and `TYPESAFE_API_KEY`. Confirm the available version with each provider and record the version the provider returns.
- Read the [model capture script](../packages/decision/capture-historical-model.mjs), [saved baseline](../packages/decision/fixtures/historical-model-capture.json), [backtest engine](../packages/decision/historical-backtest.mjs), and [Quant scoring](../packages/decision/quant-scoring.mjs). The [backtest runbook](HISTORICAL_BACKTEST.md), [live-data plan](SCAFFOLD_HBAR_LIVE_DATA_PLAN.md), [desk integration](DESK_BACKEND_INTEGRATION.md), and [price policy](PRICE_MARK_POLICY.md) explain the evidence and operating constraints.

## Evaluate each role

| Role | What to test |
| --- | --- |
| Analyst | Compare Qwen3 and Luna on identical snapshots. Check feasible proposals, cited evidence, and appropriate holds. Test Haiku or Terra in a later round if the first comparison leaves a meaningful quality or cost gap. |
| Decision selector | Compare Jev Choice, the deterministic Quant ranking, and a local model constrained to the same candidate IDs. Include Hold and Escalate. Measure improvement over the baseline and calibration on ambiguous cases. |
| Risk Officer | Use Qwen3 with a separate risk prompt for the local baseline. Benchmark Haiku and Sonnet in a later hosted round. Give each model the same exact proposal and underlying evidence. Measure unsafe approvals, missed vetoes, and unnecessary vetoes. |
| Quant | Use the existing deterministic engine. Verify candidate scores, fees, value versus holding, and reproducibility. |
| Restricted executor | Use the deterministic workflow. Verify exact approval, ownership, vault, network, nonce, expiry, spending limits, and reconciliation. |
| Owner | Preserve human approval and recovery authority. |

## Benchmark protocol

1. Use the seven historical checkpoints for regression. Add held-out calm and stressed markets, stale or missing marks, conflicting sources, exceeded mandate caps, expected gains below costs, and provider failures. Label expected outcomes before running models and allow multiple valid outcomes when supported.
2. Freeze inputs, candidate IDs, Quant scores, mandate, and observation timestamps. Compare models for each role first. Then replay the strongest lineups end to end on identical data.
3. Record invalid proposals, unsupported claims, unsafe approvals, missed vetoes, unnecessary vetoes, hold and escalation rates, latency, and cost per valid result. Report calibration only for providers returning probabilities. Include sample sizes alongside rates.
4. Apply deterministic evidence and mandate checks before ranking candidates by quality, latency, and cost. Record exact model IDs, prompt versions, settings, and case-level results.
5. Run the local benchmark first. When hosted credentials are unavailable, finish the local evaluation and record the hosted cases as pending. Keep the benchmark read-only for wallets, vaults, and production. Store credentials and sensitive provider logs outside the repository.

## Deliverable

Write `docs/AGENT_MODEL_EVALUATION.md` with a comparison table by role, failed cases, measured latency and cost, and reproduction commands. Label historical replays, fresh read-only decisions, and public testnet settlements. End with the recommended model and fallback for each role, the difference versus the local baseline, and the evidence required before a testnet settlement. If model-based selection fails to improve on the deterministic baseline, recommend retaining that baseline and state what evidence would justify a change.
