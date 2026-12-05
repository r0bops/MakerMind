# MakerMind

MakerMind is a market-making desk for independent liquidity providers and small DeFi protocols. It compares liquidity actions with holding the same assets, applies the owner's risk limits, and records the decision and execution for review. A restricted executor can act on Hedera testnet after the Risk Officer reviews the proposal and the vault owner approves the exact terms.

The primary hackathon target is **Hedera’s Smartest DeFi Agent** at ETHGlobal Agentic Markets.

The demo opens on the desk at `/desk`: agents, venues and capital on live mainnet prices, with fills simulated and labelled. It then replays two recorded events, the March 2023 USDC depeg and the August 2026 HIMS squeeze. Separately, the depeg has been replayed on Hedera testnet with team-seeded mock tokens: two owner-approved exits inside a SaucerSwap V2 range, a spot hedge, and an x402 data purchase, each with a settlement receipt. [Demo flow](docs/DEMO_FLOW.md) · [Testnet receipts](docs/DECISION_REPLAY.md) · [x402 evidence](docs/X402_SIGNAL.md)

## Judge path

On the desk, **Market scenarios → Buy pressure** quotes a purchase of mmrUSDC at a specific Hedera testnet block. The dashed chart line shows the requested target. When the operator enables the funded trader, **Run scenario on Hedera testnet** submits the bounded swap. A verified swap receipt links to the observed pool price and inventory of position #530 at the confirmation block. Select an agent to see its owner-scoped worker journal.

Open `/demo` for the wallet-free path. It shows the live Robinhood TSLA/USDG reference beside a size-specific Uniswap v4 quote, the market session and both timestamps, the three OpenCode Go model votes, the separately prompted Gemini Risk Officer, the mandatory deterministic risk verdict, and the exact Hedera receipts. The current result is a live **HOLD** because the equity market is closed and the quote diverges from the reference. The restricted executor published that HOLD, with its rejected alternatives and risk verdict, to the Hedera audit topic. The earlier trader swap and owner-approved settlement are labelled separately as recorded testnet evidence. [Live decision evidence](docs/LIVE_DECISION.md) · [Model benchmark](docs/evidence/decision-model-benchmark.json) · [Risk Officer veto replay](docs/evidence/risk-officer-veto-2026-12-05.json) · [HCS record](docs/evidence/live-decision-hcs.json)

The fresh Hedera decision is separate: the #530 market is qualified against Kraken USDC/USD as a labelled benchmark, but Jev, Luna and Gemini split between HOLD and ESCALATE, so no reduction was signed. That decision is published to HCS (sequences 14 and 15) and shown on `/demo` with the rejected 25% and 50% alternatives. The fresh settlement path still waits for the owner heartbeat and exact wallet signature: the deployed vault is withdraw-only and uses explicit owner approval. If the signature is available before recording, the same screen accepts the new decision ID and receipt; otherwise the ESCALATE record and the separately labelled historical settlement satisfy the fallback in the brief. [Fresh settlement runbook](docs/FRESH_SETTLEMENT.md)

## Run from Scaffold HBAR

MakerMind ships as an external [Scaffold HBAR](https://docs.hedera.com/solutions/tools/scaffold-hbar) template. Generate from the published release ref (`main` after the release merge, or the release tag). Node.js 24 is the documented runtime. The release check pins Scaffold HBAR 1.1.1 and npm 11.13.0. Scaffold HBAR reads `template.json`, keeps the dashboard, decision package, Compose definitions, Foundry contracts, and market fixtures, then runs the ordinary npm install at the generated project root.

```sh
npx --yes scaffold-hbar@1.1.1 makermind \
  --template 'r0bops/MakerMind#main' --yes \
  --frontend nextjs-app --solidity-framework foundry \
  --network testnet --package-manager npm --skip-hedera-skills
cd makermind
npm run replay
npm run foundry:test
npm run next:dev
```

Open `http://localhost:3000/desk?mode=live&source=verified` for the read-only verified desk, or use a replay mode such as `?mode=depeg`. The root install helper runs `npm ci` in `packages/decision` and `packages/dashboard`, so the checked-in package lockfiles remain authoritative. If the template was generated with `--skip-install`, run `npm install` at the project root. No wallet, database, model key, or gas is needed for replay, contract tests, or the read-only desk.

The optional Docker path starts PostgreSQL, prepares the ledger, and serves the dashboard:

```sh
npm run compose:up
```

Open `http://127.0.0.1:3107/desk?mode=live&source=verified`. [Technical stack](docs/TECH_STACK.md) · [Owner dashboard](docs/OWNER_DASHBOARD.md)

## Run the replay

Use Node.js 24 and npm. The local replays use checked-in inputs and need no wallet, database, API key or gas.

```sh
npm install
npm run replay
npm run replay:depeg
npm run replay:risk
npm test
```

The replay compares the USDC/tSTOCK position with holding, retaining liquidity and withdrawing different amounts of liquidity. The depeg replay compares staged exits, a static position and holding. The Risk Officer comparison records when a smaller downside estimate changes the decision. [Decision walkthrough](docs/DECISION_REPLAY.md) · [Risk Officer methodology](docs/RISK_OFFICER_REPLAY.md)

## View the dashboard

```sh
npm install
npm run next:dev
```

Open the local address printed by Next.js. The dashboard reads Hedera testnet balances and decision records. HashPack pairing uses `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`. The browser wallet option uses an injected Hedera testnet EVM provider. Owner actions require the wallet that controls the displayed vault. [Dashboard setup and test receipts](docs/OWNER_DASHBOARD.md)

The desk also shows the live funded testnet positions. **Funded USDG/TSLA** is Uniswap v4 NFT `1103185` on Robinhood Chain testnet; **Funded SaucerSwap** is SaucerSwap V2 NFT serial `493` in vault `0.0.11721019` on Hedera testnet; **Funded desk** is the combined live total. The views stay separate from the NVDA/ETH selector and from simulated totals. [Funded desk report](docs/FUNDED_DESK_REPORT.md) · [Robinhood detail](docs/DESK_POSITION_REPORT.md)

The header now switches between **Verified testnet** and **Simulation**. Verified mode starts no simulated pass, shows the owner-scoped activity stream, shared exposure budget, venue shift and owner/vault readback, and keeps every source and observation time on screen. Recorded depeg and HIMS modes are unchanged. [Integration notes](docs/DESK_BACKEND_INTEGRATION.md)

## Verify the testnet demo

These read-only checks fetch public Hedera data and use no private keys.

```sh
node packages/decision/testnet-depeg-proof.mjs \
  packages/decision/fixtures/hedera-depeg-desk-run.json \
  packages/decision/fixtures/hedera-depeg-market-run.json
node packages/decision/testnet-hedge.mjs verify packages/decision/fixtures/hedera-spot-hedge-run.json
node packages/decision/testnet-signal-purchase.mjs verify packages/decision/fixtures/hedera-x402-signal-run.json
```

The first check verifies 20 published price checkpoints, both owner approvals, the HCS-10 verdicts, and both settled exits. The second checks the exact spot swap and vault inventory. The third checks the native HBAR payment and reproduces the hedge decision with the purchased reference. [x402 evidence](docs/X402_SIGNAL.md)

The funded Robinhood position has its own reproducible public read. It reconciles the mint receipt, reproduces block `161016101` and prints a current snapshot:

```sh
MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org \
  node packages/decision/reproduce-robinhood-position.mjs
```

The public RPC serves the current position; a historical-state provider is needed for the opening-block read. [Funded position report](docs/DESK_POSITION_REPORT.md)

The Quant's scoring code has one fingerprint and one reproduce command. The desk, the worker and the verification fixture all import `packages/decision/quant-scoring.mjs`:

```sh
npm run verify:scoring --prefix packages/decision
npm run verify:hedera-scores --prefix packages/decision \
  docs/evidence/hedera-fresh-decision-2026-12-05.json
```

The first command fails if the recorded fixture's source hash changes or its
scores do not reproduce. The second does the same for the recorded Hedera
candidate inputs, Quant SHA-256 and Git commit. [Scoring notes](docs/DESK_BACKEND_INTEGRATION.md#scoring-42)

The funded desk report reads both live testnet venues and prints their native and combined totals:

```sh
node packages/decision/reproduce-funded-desk.mjs
```

[Funded desk report](docs/FUNDED_DESK_REPORT.md)

## How a decision gets to the vault

1. The decision worker validates a reference mark, evaluates feasible actions and costs, and compares each outcome with holding.
2. The Analyst publishes the proposed terms. The Risk Officer publishes a separately signed HCS-10 approval or veto. The executor checks the matching record and transaction terms.
3. The owner approves one exact action in `MandateVault`. The executor submits it once, then reconciles the recorded transaction against the position and token balances.
4. The owner can revoke the executor and recover assets. A Hedera HIP-1215 callback puts the vault in withdraw-only mode when the heartbeat goes stale.

The Foundry package contains the Solidity vault and its tests. The decision package contains the scoring, audit, decision-ledger and restricted-executor tools. PostgreSQL supports concurrent exposure reservations and the paid-signal budget. The Next.js dashboard reads live vault state and HCS records. The owner approves exact reduction terms with `approveReduction`; the dashboard never holds the executor key. [Vault architecture](docs/TESTNET_FIXTURE.md) · [Shared budget](docs/EXPOSURE_BUDGET.md) · [Owner lifecycle](docs/DESK_BACKEND_INTEGRATION.md#owner-lifecycle-25-47)

The demo's main venue is SaucerSwap V2 on Hedera testnet. The V3 study uses public market observations, and the Uniswap check uses a third-party Robinhood Chain testnet position. The Aqua0 policy is a local mock. [V3 market study](docs/ORDERBOOK_ECONOMICS.md) · [Uniswap venue evidence](docs/UNISWAP_VENUE_CHECK.md) · [Aqua0 mock](docs/JIT_POLICY.md)

## Dependencies and reuse

The template manifest declares Next.js App Router, Foundry, and npm. The private root package delegates installs, replays, contract tests, and the dashboard to the checked-in package lockfiles:

| Root command                                     | Delegates to                           |
| ------------------------------------------------ | -------------------------------------- |
| `npm run replay`                                 | `packages/decision/replay.mjs`         |
| `npm run foundry:test`                           | `forge test --root packages/foundry`   |
| `npm run next:dev` / `next:build` / `next:start` | `packages/dashboard` Next.js scripts   |
| `npm run compose:up` / `compose:down`            | `compose.yaml`                         |
| `npm run verify:scoring`                         | `packages/decision/verify-scoring.mjs` |

This branch uses Foundry and the SaucerSwap contracts, the Hiero SDK, ethers, the x402 Hedera packages, PostgreSQL and node-postgres, plus Next.js, React, and WalletConnect for the owner dashboard. The price fixture cites recorded Kraken trades. [Technical stack](docs/TECH_STACK.md) · [Trade fixture](packages/decision/fixtures/usdc-depeg-kraken-2023-03.json)

Scaffold HBAR supplies the external-template contract used here and the generated-project layout this release follows. The bridge work cites Scaffold HBAR's [LayerZero HTS connector](https://github.com/hedera-dev/scaffold-hbar/blob/9bda040d6ba377766696e3c96c7b98e893dfacee/packages/foundry/contracts/layerzero/hts/HTSConnector.sol). [Scaffold HBAR CLI](https://github.com/hedera-dev/create-scaffold-hbar)

## Release checks

`.github/workflows/scaffold-hbar.yml` runs the pinned Scaffold HBAR 1.1.1 generation on Node 24 and npm 11, then runs the replay, Foundry tests, a generated `/desk` load check, and Compose validation against the generated tree. It uses the published branch or tag rather than a local copy when the ref is available. Run the same commands against the stable ref before announcing the template. [Release evidence](docs/SCAFFOLD_HBAR_RELEASE.md) · [Issue #20](https://github.com/r0bops/MakerMind/issues/20)

## Project references

- [Demo flow and screens](docs/DEMO_FLOW.md), [demo spec](docs/DEMO.md) and [recorded market data](data/README.md)
- [Live decision evidence](docs/LIVE_DECISION.md), [market qualification and execution guards](docs/LIVE_EXECUTION_GUARDS.md), [fresh settlement runbook](docs/FRESH_SETTLEMENT.md), [evidence index](docs/evidence/README.md) and [submission checklist](docs/SUBMISSION.md)
- [Tracks and submission rules](docs/TRACKS.md)
- [Technical design and local stack](docs/TECH_STACK.md)
- [Product requirements](HACKATHON-PRD.md) and [pitch](MakerMind_Pitch.pdf)
- [Design decisions on liquidity actions, price validity, treasury roles, and order-book economics](docs/DECISIONS.md)
- [Delivery roadmap](https://github.com/r0bops/MakerMind/issues/1) and [independent technical review](https://github.com/r0bops/MakerMind/blob/second-opinion/SECOND-OPINION.md)
