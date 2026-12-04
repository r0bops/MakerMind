# Verified desk integration

This document describes the integration added on `feat/desk-backend-integration` for roadmap #48 and PR #49. It covers the verified testnet view, the owner lifecycle and the budgeted venue-shift view. It labels every result with its evidence class.

## What changed

| Surface | Change | Evidence class |
| --- | --- | --- |
| `/desk` source switch | `Verified testnet` and `Simulation` are separate sources. Verified starts no pass timer, no randomized flow and no fill animation. | live read + deterministic fixtures |
| `/desk` verified tabs | Position, Activity, Exposure, Venue shift, Owner/vault, Decision and Quant code. | mixed, labelled per panel |
| `/api/desk/chain` | Adds `source` metadata per quote, retained observation time, `robinhoodPosition`, and the existing NFT 1102981 read. | live or cached |
| `/api/desk/verified` | Aggregates chain, owner exposure, venue shifts, scoring and vault readback with a status per producer. | live / unavailable |
| `/api/events` | Owner/vault filters, stable IDs, original timestamps, replay dedupe, producer status and budget. | live or receipt replay |
| `/api/desk/exposure` | Owner-scoped reserved, released and settled exposure from the PostgreSQL ledger. | live ledger |
| `/api/desk/shifts` | Reconciled shift rows with both receipts and the combined HCS record, plus the declined-recentre fixture. | live ledger / fixture |
| `/api/desk/decisions` | Proposal, deterministic scores, risk verdict, exact-terms approval, submission and receipt state. | fixture rehearsal / pending public action |
| `/api/desk/scoring` | Shared scoring fingerprint, commit, fixture and reproduce command. | verified |
| `/vault?decision=…` | Reuses owner pairing and the numbered `approveReduction` wallet transaction. | simulated wallet in tests |

## Position report (#44)

NFT `1103185` on Robinhood Chain testnet (chain `46630`) is read at one pinned block. The report keeps the actual mint deposit (`2339` USDG base units and `15999999998131` TSLA base units) as the hold basket and values both sides at the same pool price. It preserves the separate NFT `1102981` liquidity read. The report is documented in [DESK_POSITION_REPORT.md](DESK_POSITION_REPORT.md).

Public evidence: [mint transaction](https://explorer.testnet.chain.robinhood.com/tx/0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a) and [Hedera sequence 11](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/11). The current read is `.agent`-free and uses only public RPC.

A read-only reproduction on 4 December 2026 returned a live snapshot at block `161049482` (`0xaff159ee...1070`, `2026-12-04T20:58:40Z`): owner verified, principal `2339` USDG + `15999999998131` TSLA raw units, zero fees proved by fee growth, LP value `4489` and hold value `4489` USDG base units, difference `0`, and `0.0000098974` ETH gas across five receipts. The live chain API at block `161050038` returned the same `4489 / 4489 / 0` comparison and kept NFT `1102981` as a separate `978432938475734`-liquidity observation. [Screenshots](evidence/README.md).

## Activity (#35)

The desk consumes `/api/events` with an owner and vault. The server suppresses shared coordination and shared worker records when an owner is supplied; owner-scoped records are the vault-filtered audit topic plus owner-filtered PostgreSQL journals. The audit parser now emits a proposal, deterministic scores, an approval or veto, and the execution receipt.

The client keeps a `seen` set by stable event ID, so an SSE reconnect cannot duplicate a message or rewrite its timestamp. The chat and activity tab group events by decision ID and show the x402 amount, running spend against the cap, source receipt and Hedera receipt. Pending producers are listed explicitly rather than rendered as zero.

## Scoring (#42)

`packages/decision/quant-scoring.mjs` is the single scoring implementation. The demo desk imports it through `packages/dashboard/lib/desk-engine.js`; the worker imports the same module for its hold comparison. The fingerprint covers `quant-scoring.mjs` and `holding-score.mjs` and is returned with the Git commit.

```sh
node packages/decision/verify-scoring.mjs
# or
npm run verify:scoring --prefix packages/decision
```

The command recomputes the recorded fixture and fails if the source SHA-256 differs from the recorded decision. A changed implementation is therefore detected before its scores can be presented as the recorded Quant's output.

## Owner lifecycle (#25, #47)

`GET /api/desk/verified` reads the selected vault, owner, block, capabilities and mandate. A mandate is shown as `ACTIVE` only when the deployed contract returns a non-expired mandate with a non-zero action limit. A browser draft from onboarding is labelled as a draft and never as an active mandate.

The decision lifecycle is:

1. `POST /api/desk/decisions` with `intent: "create"` stores the exact terms, deterministic score, fingerprint, verdict and expiry.
2. The owner opens `/vault?decision=…`, reviews the exact terms and signs `approveReduction(nonce, terms)` with the existing wallet flow.
3. The server verifies the Mirror Node contract result: success, selected vault, owner signer and exact calldata. A chat phrase cannot record an approval.
4. `packages/decision/desk-executor.mjs` claims the approved decision, rechecks the vault mandate and owner approval digest, journals the exact transaction before broadcasting, and reconciles the terminal receipt. A retry returns the journaled transaction instead of signing twice.
5. A rejection, veto, expiry or non-approval keeps the decision out of the executor path. The desk shows the authoritative status.

The browser test uses a simulated owner wallet. A public testnet submission requires an executor-enabled vault, the owner's approval key, and `MAKERMIND_EXECUTOR_ID`/`MAKERMIND_EXECUTOR_KEY` in the worker environment. Those are not in the dashboard. The handback records this as an owner/operator action, not as a completed public transaction.

## Shared budget and venue shift (#17, #34)

The budget panel reads the existing owner-scoped PostgreSQL ledger. It shows capacity, reserved, settled, released and available exposure plus each ledger entry. The integration test proves two independent workers contend on the owner row, only one reservation can win, a cancelled unsigned reservation is released, a repeated settlement is idempotent, and older evidence cannot replace a newer balance.

The shift panel reads the venue settlement journal. A reconciled row links the SaucerSwap reduction, the Robinhood Chain Uniswap mint and the combined HCS record. The payload now carries the HCS record only when the destination is a public testnet execution. If the journal has no row, the panel says so and does not treat the standalone NFT 1103185 mint as a coordinated shift.

The planner fixture includes the required declined recentre: expected gain `1.25` USD against a cost of `1.87` USD, so the decision is `HOLD · COST_EXCEEDS_EXPECTED_GAIN`. It is labelled as a recorded planner fixture, not a fill.

## Reproduction

```sh
git fetch origin main
git worktree add -b feat/desk-backend-integration ../MakerMind-integration origin/main
cd ../MakerMind-integration
npm ci --prefix packages/decision
npm ci --prefix packages/dashboard

npm test --prefix packages/decision
npm run verify:scoring --prefix packages/decision
npm run test:desk --prefix packages/dashboard
npm run test:activity --prefix packages/dashboard
npm run build --prefix packages/dashboard
npx playwright install chromium
npm test --prefix packages/dashboard
```

If the Google Fonts endpoint is unavailable while building offline, Next accepts a local CSS map through `NEXT_FONT_GOOGLE_MOCKED_RESPONSES`; the verification run used that only for the local build. The checked-in code and CI build command are unchanged.

PostgreSQL integrations use a disposable database:

```sh
docker run -d --rm --name makermind-test-pg \
  -e POSTGRES_USER=makermind -e POSTGRES_PASSWORD=makermind-test -e POSTGRES_DB=makermind_test \
  -p 55432:5432 postgres:16-alpine
export MAKERMIND_TEST_DATABASE_URL=postgresql://makermind:makermind-test@127.0.0.1:55432/makermind_test
export MAKERMIND_WORKER_ACTIVITY_DATABASE_URL=$MAKERMIND_TEST_DATABASE_URL
npm run test:budget --prefix packages/decision
npm run test:decisions --prefix packages/decision
node --test packages/decision/test/worker-activity.integration.mjs
```

The funded position reproduction is opt-in and needs a historical-state RPC:

```sh
MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org \
  node packages/decision/reproduce-robinhood-position.mjs
```

## Evidence labels

- **Historical receipt:** the mint transaction, HCS sequence 11, recorded decision fixtures.
- **Live read:** the current Robinhood position, Hedera Mirror Node activity, the owner ledger and the vault readback.
- **Fork rehearsal / fixture:** the decision lifecycle terms and the declined recentre. They exercise the code path but are not public settlements.
- **Simulated wallet:** Playwright owner approvals. They verify the exact-terms calldata and reload behaviour without spending testnet funds.
- **Blocked public action:** no executor-enabled vault and signing key were supplied for a new #47 settlement, and no venue operator was supplied for a #34 coordinated shift.
