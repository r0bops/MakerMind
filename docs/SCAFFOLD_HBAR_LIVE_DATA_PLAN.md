# Scaffold HBAR release and live-data plan

> Implementation status: the root install/template metadata, the generated-project commands, the pinned smoke workflow, and the verified-snapshot status change are implemented. The live-data P0 work and the published-ref/stable-ref dispatches remain open. See [release verification](SCAFFOLD_HBAR_RELEASE.md).

Baseline is `develop` from `main` at `9c5c23e`. The release has two independent outcomes. A developer can generate and run MakerMind from Scaffold HBAR, and the desk can turn fresh market observations into a recorded, owner-reviewed testnet decision. Keep replay available for reproducible evaluation. [Technical design](TECH_STACK.md)

## 1. Release the Scaffold HBAR template

Scaffold HBAR 1.1.1 fetched `r0bops/MakerMind` and generated files in a disposable directory when dependency installation was skipped. The regular install failed at the generated project root with `ENOENT` for `package.json`. The CLI also advertised root commands such as `next:dev` and `foundry:test`. MakerMind has package-level npm lockfiles, a frontend at `packages/dashboard`, and Foundry at `packages/foundry`. The template manifest is optional in the CLI and is part of the MakerMind release plan. [External templates](https://docs.hedera.com/solutions/tools/scaffold-hbar#creating-your-own-template) · [PRD](../HACKATHON-PRD.md#build-foundation-scaffold-hbar-and-the-hedera-harness) · [Issue #20](https://github.com/r0bops/MakerMind/issues/20)

| Step | Work | Acceptance |
| --- | --- | --- |
| Root install | Add a private root npm package, lockfile, and scripts that use the existing dashboard and decision lockfiles. Start with delegating scripts so package-level installs, Docker builds, and CI can use the same entry points. | The CLI's ordinary npm install succeeds in a fresh output directory and installs both packages. Existing package installs still pass. |
| Template metadata | Add `template.json` declaring Next.js App Router, Foundry, and npm. Keep Node 24 as the documented MakerMind runtime and verify the selected Scaffold HBAR version with that runtime. | Choose and inspect the generated project. It retains the dashboard, decision package, Compose definitions, Foundry contracts, and market fixtures. |
| Startup and tests | Support the relevant root commands the CLI advertises, including `next:dev` and `foundry:test`. Document the supported local launch, replay, and contract test commands in the generated README. Scope any deployment command to a verified target and the existing vault setup. | A new developer can run a replay, pass Foundry tests, and load `/desk` in a read-only or replay configuration with no wallet or model credentials. |
| Release check | Generate from the published candidate ref with a pinned CLI and npm. Run the smoke checks against the generated tree in CI. Record the successful output and cite the upstream Scaffold HBAR connector and other reused components in the README. | Repeat the same checks against the stable ref before announcing it. Verify setup with and without Docker for the documented use cases. |

Use a clean directory and replace `CANDIDATE_REF` with the published branch or tag documented for the release. Keep dependency installation enabled for the acceptance test.

```sh
npx --yes scaffold-hbar@1.1.1 makermind-smoke \
  --template 'r0bops/MakerMind#CANDIDATE_REF' --yes \
  --frontend nextjs-app --solidity-framework foundry \
  --network testnet --package-manager npm --skip-hedera-skills
cd makermind-smoke
npm run replay --prefix packages/decision
npm run foundry:test
npm run next:dev
```

## 2. Move the decision path from replay to live observations

A read-only check against revision `9c5c23e` at 02:27 UTC on 5 December 2026 confirmed live Robinhood and SaucerSwap position reads, Hedera vault readback, and an open activity stream. The market endpoint returned GeckoTerminal candles for NVDA and ETH timestamped 02:25 UTC. The default owner's exposure endpoint returned HTTP 503 with `Unknown owner exposure mandate`. The decisions and venue-shift endpoints returned zero rows. The scoring endpoint exposed the fixture, while commit verification was unavailable inside the deployed image. Producer status `polling` confirms that a reader is active. It takes a new attributable event to confirm the corresponding worker is producing live decisions.

The first change on `develop` makes the verified snapshot report partial availability when a required read is cached, missing, or unverifiable. It also preserves the chain observation timestamp on cached reads. An empty journal remains a valid observation. [Verified snapshot route](../packages/dashboard/app/api/desk/verified/route.js)

| Priority | Surface | Current evidence | What is left |
| --- | --- | --- | --- |
| P0 | Market observations and pricing | The dashboard reads public market feeds. The live chart can drive simulated fills. The recorded data service computes signals from historical files, and the seeded Hedera reference policy is a fixture. | Add a backend market snapshot for one allowlisted pair, with an independent reference, onchain quote or pool observation, and explicit age, units, network, and finality. Separate observation time from fetch time. Validate source agreement, decimals, depth and price age before candidate sizing. Until inputs pass, allow a read-only outcome and retain owner withdrawal. [Price policy](PRICE_MARK_POLICY.md) · [Market signals](MARKET_SIGNALS.md) |
| P0 | Position and source health | Robinhood NFT `1103185` and SaucerSwap serial `493` already have funded public testnet reads. NVDA and ETH market selections do not change the identity of those positions. | Preserve the original observation time on cache hits and surface each source state. Derive the aggregate status from the underlying reads. Treat the reviewed testnet pair, pool, vault and custody as a single identity before using them in a decision. Extend coverage to additional positions when funded evidence exists. [Funded positions](FUNDED_DESK_REPORT.md) · [Issues #44](https://github.com/r0bops/MakerMind/issues/44), [#46](https://github.com/r0bops/MakerMind/issues/46) |
| P0 | Budget and decisions | PostgreSQL is serving reads. The dashboard's default owner has no initialized exposure mandate and no decision rows. A fork and simulated wallet cover the existing decision lifecycle. | Set up an explicit testnet owner and vault with observed custody, a fresh valuation and owner-approved capacity. Initialize the ledger through the existing budget API or operator tooling. Run one real-data decision in read-only mode and persist it with its snapshot and provenance. Funded submission is a separate operator step after owner approval. [Budget](EXPOSURE_BUDGET.md) · [Issues #17](https://github.com/r0bops/MakerMind/issues/17), [#47](https://github.com/r0bops/MakerMind/issues/47) |
| P0 | Live agent activity and audit | The deployed desk polls Mirror Node and configured journals. The previous model capture is a replay. Existing testnet scripts published earlier HCS proposals and vetoes. | Connect a worker to the validated market snapshot and owner-scoped ledger. Record each new proposal, scores, veto or escalation, and receipt with stable IDs. Verify browser ingestion and reconnect deduplication. Make the scoring evidence reproducible in the image, and publish the new decision's Quant hash and Git revision to HCS with the correct submitter. [Integration](DESK_BACKEND_INTEGRATION.md) · [Issues #35](https://github.com/r0bops/MakerMind/issues/35), [#42](https://github.com/r0bops/MakerMind/issues/42) |
| P1 | Signals and x402 | A public testnet x402 payment exists for a calculated historical signal. | Compute live volatility, LVR inputs, fee estimates and imbalance from attributable market data. Return calculation window and source references. Meter one paid, current signal against the existing cap and reconcile its real payment without double-counting a retry. [Payment proof](X402_SIGNAL.md) |
| P1 | Venue shift and bridge | The shift journal is empty for the default owner. The planner also provides a labelled historical decline. The bridge has a fork rehearsal and public route preflight. | Keep the planner example in replay context. Verify a current decline or a completed shift with both dated receipts and the combined HCS record. Test bridge settlement separately after wallets, token peers and custody are ready. [Issues #34](https://github.com/r0bops/MakerMind/issues/34), [#36](https://github.com/r0bops/MakerMind/issues/36) |
| P2 | Additional venues and execution | The NVDA chart and venues already display public market information. Public SaucerSwap NVDA pool setup, one order-book place/cancel, an ETH mainnet run and an external shadow report remain open. The Aqua policy has a mock consumer and a fork rehearsal. | Treat each as separate acceptance work with the intended chain and assets, executable quotes or positions, and evidence for any reported execution. [Issues #45](https://github.com/r0bops/MakerMind/issues/45), [#27](https://github.com/r0bops/MakerMind/issues/27), [#43](https://github.com/r0bops/MakerMind/issues/43), [#9](https://github.com/r0bops/MakerMind/issues/9) · [Aqua policy](JIT_POLICY.md) |

Start with the existing Hedera vault and a supported read-only market if the test pair lacks a credible independent reference. A separate testnet asset may be needed for the first owner-approved live action. Keep the historical depeg/HIMS data and authored decisions in replay, and keep live data, cached data, unavailable data, and modeled fills separately labelled. A live public market feed, a funded testnet position, and mainnet execution are distinct evidence.

## 3. Use JEV for decisions and separate models for the other agents

Use TypeSafe Jev as the working interpretation of JEV. Its Choice API accepts a bounded list of options and returns the selected option and probabilities. Use the provider's model list to resolve a concrete version for evaluation. Persist the returned model ID and the policy version for each decision. [TypeSafe Choice](https://docs.typesafe.ai/primitives/choice) · [TypeSafe API](https://docs.typesafe.ai/api/system-one)

| Role | Proposed runtime | Authority and output |
| --- | --- | --- |
| Analyst | Run local Qwen3 first, then benchmark GPT‑6 Luna (`gpt-6-luna`) on the same inputs. | Proposes actions and cites the snapshot fields that support them. Return a validated schema with candidate IDs and evidence references. |
| Quant | Existing deterministic `quant-scoring.mjs`. | Builds or validates the feasible set, scores all validated candidates against `HOLD`, and binds the results to the snapshot and code hash. |
| Decision model | JEV Choice. | Selects a candidate ID from the Quant's feasible set. The first shadow run includes `HOLD` and `ESCALATE`. The application checks output shape, confidence and margin under an evaluated policy and records the choice as a recommendation. |
| Risk Officer | Use a separate Qwen3 prompt for the local test. Keep hosted Risk Officer candidates for a later round. | Independently evaluates the exact chosen candidate and its evidence. Can veto or escalate it. Deterministic rules enforce mark validity, owner limits, custody, spending and expiry. |
| Owner | Wallet and mandate. | Retains exact-terms approval, revocation, and withdrawal. |
| Restricted executor | Existing deterministic worker. | Rechecks the approval, custody, limits, and saved submission before signing and reconciles the receipt before updating capital. |

The first round starts with the existing local `Qwen3-1.7B-Q4_K_M` model through llama.cpp. Replay the seven USDC/HIMS checkpoints with separate Analyst and Risk Officer prompts. Then run Luna against the frozen Analyst inputs and Jev Choice against the frozen decision menus. Compare Jev's selected IDs and probabilities with the deterministic ranking and reviewer labels. Keep the same snapshots and policy versions across the comparisons. [Local model runbook](HISTORICAL_BACKTEST.md#recorded-local-model-run) · [GPT‑6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) · [TypeSafe Choice](https://docs.typesafe.ai/primitives/choice)

The direct hosted tests need `OPENAI_API_KEY` and `TYPESAFE_API_KEY` in the local benchmark environment. Qwen3 uses the loopback inference server. Record the actual model IDs returned by each provider. Keep wallet credentials outside this benchmark.

### Benchmarks and readiness

A fresh CPU run with local Qwen3 completed all seven checkpoints and reproduced the saved candidate choices and verdicts. Qwen3 proposed a 50% reduction every time. All three USDC proposals and two of four HIMS proposals were vetoed. The HIMS replay simulated two fills. This run is the local baseline for the hosted comparisons.

1. Reuse the seven saved USDC/HIMS checkpoints for regression, freeze inputs and labels, then add held-out calm and stressed snapshots. Include stale marks, a missing reference, venue divergence, closed minting, insufficient exposure budget and unavailable providers. The Qwen3 replay chose the same reduction at all seven checkpoints and sometimes misread the ratio or imbalance flags. [Recorded model evaluation](HISTORICAL_BACKTEST.md#recorded-local-model-run)
2. Run the deterministic baseline and the model variants on the same snapshot and candidate set. Report supported evidence and invalid selections, false approvals and missed vetoes, hold/escalate rates, agreement with reviewer labels, confidence calibration, latency, cost, and modeled after-cost outcome versus holding. Report in-sample and held-out results separately.
3. Freeze the prompts and model versions before the shadow run. On malformed output, timeout, material disagreement, or inadequate data, hold or escalate. Store the result, model/version, input digest, candidate scores, evidence identifiers and data timestamps in the owner-scoped journal. Keep raw provider text or sensitive request data out of public HCS records.
4. Require zero mandate bypasses in negative tests, reproducible replay for the saved inputs, and a read-only shadow run that reports all failures and holds. Complete the first approved testnet decision only when an authorized owner and operator are available. Record the approval and execution receipts and independently reconcile the position change.

## Implementation order

1. Package and validate the Scaffold HBAR smoke test in parallel with read-only data work.
2. Correct snapshot status and observation timestamps. Build one validated source adapter and record owner-scoped shadow decisions from real inputs.
3. Run the Qwen3 local baseline first, then the Luna Analyst and Jev decision evaluations. Wire the selected role configurations into the shadow worker after reviewing the results.
4. Initialize the approved testnet budget and complete one exact-terms owner-approved settlement through the existing executor. Leave additional venues, the bridge and mainnet execution as separately tracked releases.
