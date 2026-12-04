# Roadmap #48 handback

- Branch `feat/desk-backend-integration`
- [PR #49](https://github.com/r0bops/MakerMind/pull/49)
- Base `origin/main` at `8a70c5e`, with the initial #44 position report included

## Per-issue result

| Issue | Implementation | Status | Browser / test evidence | Public receipt or blocker |
| --- | --- | --- | --- | --- |
| **#46** Data sources | Verified testnet and simulated sources are separate. Source metadata carries network, asset, owner/vault, observation time and producer. Verified starts no `runPass`, random flow or simulated fill. Stale, empty, unavailable and cached states are distinct. | Implemented; recommend closure after review | 17 Playwright tests; source switch twice, recorded mode twice, asset switch, stale/unavailable/failed snapshot, reconnect dedupe. | Live chain API and screenshots in `docs/evidence/`. |
| **#44** Positions | NFT `1103185`, USDG/TSLA, Robinhood testnet `46630`, owner `0x8eed…c4cb`. Pinned block, ownership, amounts, range, liquidity, v4 fee growth, actual mint hold basket, gas once, missing ETH→USDG conversion labelled. NFT `1102981` preserved separately. | Robinhood slice complete; full issue still needs SaucerSwap, Ethereum and desk-wide custody. Do not close yet. | 66 decision tests; position tests; reproduction below. | Mint `0x11f1abd0…124a`; HCS sequence 11. Live block `161050038`; reproduction block `161049482`: LP `4489` = hold `4489` USDG base units, difference `0`, zero fees, gas `0.0000098974 ETH`. |
| **#35** Activity | Owner-scoped SSE; proposal, scores, risk verdict, x402 payment/running spend, submission and receipt grouped by decision ID. Stable IDs, original timestamps, reconnect dedupe, pending producers, owner/vault filter, shared topics suppressed in strict mode. | Implemented; recommend closure after review | Activity unit tests; Playwright activity tab; replay stream test; reconnect event count stays 5. | Recorded replay receipts (HCS messages and HashScan); live Mirror Node events where configured. Bridge/x402 producers show pending when not configured. |
| **#25** Owner journey | Onboarding draft carried into desk; selected vault owner/network/block/capabilities/mandate read from chain; mandate shown active only on readback; link reuses vault pairing, deposit, pause, receipt and exact-terms approval. | Core journey implemented; unaided participant session outstanding. Do not close yet. | Onboarding review screenshot; vault panel; wrong-owner test; deposit/pause tests. | Selected vault `0.0.11721019` reads owner `0.0.11720073` but has no readable mandate, so UI says `NOT ACTIVE`. Needs Reown project + participant for full acceptance. |
| **#42** Quant scoring | One shared `packages/decision/quant-scoring.mjs` used by desk and worker. SHA-256 + Git commit recorded in decisions and testnet proposal payloads. Verification command reproduces the fixture or rejects a changed fingerprint. | Code complete; public HCS publication still needs funded keys. Do not close yet. | 66 decision tests; `verify:scoring` verified with `failures: []`. | Fingerprint `03dc75e9…6416`; fixture recorded commit `8a70c5e`; runtime decisions record current commit. No new public HCS message was signed. |
| **#47** Operational controls | Decision ledger: proposal, deterministic score, risk verdict, exact-terms owner approval (`approveReduction`), restricted executor claim/journal/reconcile, mandate recheck, expiry/veto/reject handling, idempotent retry, reload state. Signing key only in executor CLI. | Backend and simulated-owner path complete; one public testnet action outstanding. Do not close yet. | 2 decision-ledger integration tests + 3 approval unit tests; 4 Playwright decision tests (wrong owner, rejection, veto, submitted reload); API create/reject exercised live against local DB. | Blocker: executor-enabled vault and owner/executor signing keys were not supplied. Chat phrase alone cannot approve; UI links to exact terms. |
| **#17** Shared budget | Owner-scoped PostgreSQL ledger exposed in the desk: capacity, reserved, settled, released, available and entries. Concurrency, cancellation, failure, retry and stale-evidence tests. | Implemented; recommend closure after review | 11 PostgreSQL budget tests. Browser exposure screenshot. | Local integration fixture (not public capital). |
| **#34** Venue shift | Shift panel shows source reduction receipt, destination mint receipt and combined HCS record; journal only records HCS for public execution. Reservation before signing and terminal reconciliation remain in the existing ledger. Declined recentre fixture shows cost `1.87` > gain `1.25` with `COST_EXCEEDS_EXPECTED_GAIN`. | Display/backend path complete; one coordinated public run outstanding. Do not close yet. | Shift panel screenshot; venue-shift audit tests; budget tests. | Standalone NFT 1103185 mint is **not** presented as a coordinated shift. Blocker: SaucerSwap + Robinhood venue signers and operator run. |
| **#48** Tracker | Milestones integrated; public-signer gaps remain. | Partial; keep open | See above. | Owner/operator actions below. |

## Verification commands and results

Run from the clean worktree root unless noted.

```sh
npm ci --prefix packages/decision
npm ci --prefix packages/dashboard

npm test --prefix packages/decision
# 66 passed, 0 failed

npm run verify:scoring --prefix packages/decision
# verified: true, failures: []

MAKERMIND_TEST_DATABASE_URL=postgresql://makermind:makermind-test@127.0.0.1:55432/makermind_test \
  npm run test:budget --prefix packages/decision
# 11 passed

MAKERMIND_TEST_DATABASE_URL=postgresql://makermind:makermind-test@127.0.0.1:55432/makermind_test \
  npm run test:decisions --prefix packages/decision
# 2 passed

MAKERMIND_WORKER_ACTIVITY_DATABASE_URL=postgresql://makermind:makermind-test@127.0.0.1:55432/makermind_test \
  node --test packages/decision/test/worker-activity.integration.mjs
# 1 passed

npm run test:desk --prefix packages/dashboard
# 10 passed
npm run test:activity --prefix packages/dashboard
# 5 passed
npm run test:native --prefix packages/dashboard
# 1 passed

NEXT_FONT_GOOGLE_MOCKED_RESPONSES=/tmp/opencode/font-mocks.cjs \
  NEXT_TELEMETRY_DISABLED=1 npx next build --webpack
# exit 0; all routes including /api/desk/{verified,exposure,shifts,scoring,decisions}

npx playwright test
# 18 passed

~/.foundry/bin/forge test --root packages/foundry
# 37 passed
```

The browser suite includes the existing vault/wallet tests, the #44 position tests, verified source switching, failed/stale sources, activity reconnect dedupe, budget/shift/code panels, owner exact-terms approval, wrong owner, rejected signature, veto and submitted-decision reload.

## Browser evidence

- `docs/evidence/verified-position.png`
- `docs/evidence/verified-activity.png`
- `docs/evidence/verified-exposure.png`
- `docs/evidence/verified-shift.png`
- `docs/evidence/verified-vault.png`
- `docs/evidence/verified-decision.png`
- `docs/evidence/onboarding-review.png`

## Clean-checkout reproduction

```sh
git fetch origin feat/desk-backend-integration
git worktree add ../MakerMind-integration origin/feat/desk-backend-integration
cd ../MakerMind-integration
npm ci --prefix packages/decision
npm ci --prefix packages/dashboard
npm run verify:scoring --prefix packages/decision
npm test --prefix packages/decision
npm run test:desk --prefix packages/dashboard
npm run test:activity --prefix packages/dashboard
npm run build --prefix packages/dashboard
npx playwright install chromium
npx playwright test
```

PostgreSQL tests need a disposable database; see [DESK_BACKEND_INTEGRATION.md](DESK_BACKEND_INTEGRATION.md#reproduction). The funded position reproduction is opt-in and read-only:

```sh
MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org \
  node packages/decision/reproduce-robinhood-position.mjs
```

## Remaining owner/operator actions

1. **#47 public action:** provide an executor-enabled vault, owner approval signer and `MAKERMIND_EXECUTOR_ID`/`MAKERMIND_EXECUTOR_KEY` in the worker environment. The command is `node packages/decision/desk-executor.mjs submit <decision-id> <owner>`, then `reconcile`. Record the decision ID, approval transaction and execution receipt.
2. **#42 public record:** publish one decision with the fingerprint/commit fields already in the proposal payload.
3. **#34 coordinated shift:** supply the SaucerSwap and Robinhood venue signers, run the staged reservation/mint/reconcile flow, publish the combined HCS record and verify both receipts.
4. **#25 full acceptance:** configure `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`, a selected vault with a readable mandate and an unaided participant; record onboarding time and any rejected/expired cases.
5. **#44 full coverage:** SaucerSwap and Ethereum funded position reads, desk-wide custody proof and time-aligned cost conversions.
