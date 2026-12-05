# Verified desk integration

This document describes the integration added on `feat/desk-backend-integration` for roadmap #48 and PR #49. It covers the verified testnet view, the owner lifecycle and the budgeted venue-shift view. It labels every result with its evidence class.

## What changed

| Surface | Change | Evidence class |
| --- | --- | --- |
| `/desk` | The desk opens on the observed reference price. Funded positions come from testnet reads. Buy pressure previews a SaucerSwap quote and submits on explicit confirmation. Quiet market, price whipsaw and venue flow have their own simulated paths. | observed prices, testnet receipts and labeled scenarios |
| `/desk` verified tabs | Market price, Position, SaucerSwap, Funded desk, Activity, Exposure, Venue shift, Owner/vault, Decision and Quant code. | mixed, labelled per panel |
| `/api/desk/chain` | Adds `source` metadata per quote, retained observation time, `robinhoodPosition`, and the existing NFT 1102981 read. | live or cached |
| `/api/desk/verified` | Aggregates chain, owner exposure, venue shifts, scoring and vault readback with a status per producer. | live / unavailable |
| `/api/events` | Owner/vault filters, stable IDs, original timestamps, replay dedupe, producer status and budget. | live or receipt replay |
| `/api/desk/exposure` | Owner-scoped reserved, released and settled exposure from the PostgreSQL ledger. | live ledger |
| `/api/desk/shifts` | Reconciled shift rows with both receipts and the combined HCS record, plus the declined-recentre fixture. | live ledger / fixture |
| `/api/desk/decisions` | Proposal, deterministic scores, risk verdict, exact-terms approval, submission and receipt state. | fixture rehearsal / pending public action |
| `/api/desk/scoring` | Shared scoring fingerprint, commit, fixture and reproduce command. | verified |
| `/desk?manage=vault&decision=…` | Opens owner controls inside the desk for the numbered `approveReduction` wallet transaction. | simulated wallet in tests |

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

The Hedera #530 candidate scores use the same `holding-score.mjs` versus-hold arithmetic and record the scoring input/output with the Quant SHA-256 and Git commit. The evidence command is:

```sh
npm run verify:hedera-scores --prefix packages/decision \
  docs/evidence/hedera-fresh-decision-2026-12-05.json
```

It fails if the recorded code, commit or candidate score does not reproduce.

## Owner lifecycle (#25, #47)

`GET /api/desk/verified` reads the selected vault, owner, block, capabilities and mandate. A mandate is shown as `ACTIVE` only when the deployed contract returns a non-expired mandate with a non-zero action limit. A browser draft from onboarding is labelled as a draft and never as an active mandate.

The decision lifecycle is:

1. The operator runs `node packages/decision/desk-executor.mjs create operator-plan.json` with the decision ledger configured. The plan contains `owner`, `vault`, `asset`, `terms` (serial, liquidity, token minima and deadline) and the scoring inputs from the decision worker. The CLI reads the owner, custody, live position size, mandate and next nonce from Hedera, and simulates the exact approval before storing the decision. Rehearsal rows and rows from before this change require a fresh operator proposal.
2. The owner reviews `/desk?manage=vault&decision=…` and signs the exact numbered `approveReduction` transaction. The decision panel shows the decision ID, candidate, evidence digest, Quant SHA-256 and commit, exact terms, shared expiry, risk verdict, pending state and rejection/failure reason. The API verifies the vault, signer, calldata and receipt. After a reload, **Check approval receipt** resumes a pending approval using its saved transaction ID. An owner using an EVM browser wallet can explicitly reject a pending decision with a signature bound to that decision. HashPack can decline its approval prompt.
3. The restricted executor uses the per-action approval path. It rechecks the live size cap and custody and matches the exact approval digest. It saves the signed transaction bytes and ID before broadcast. Retrying `submit` uses those same bytes while valid. If a saved transaction expires, reconcile its original ID before replacing the action. The dashboard receives only the submission reference.
4. The contract enforces the exact numbered approval on chain. The standing-mandate automatic reduction method is a separate contract entry point. The desk requires an active size cap as an additional check for the numbered action.

The decision panel displays the persisted Risk Officer record separately from the
deterministic ledger verdict: status, reason, Analyst and Risk Officer proposal
and verdict sequences, the HCS verdict link, the candidate, evidence digest,
Quant SHA-256 and Git commit. The operator can satisfy the reviewer with
`review-desk-proposal.mjs`, which calls Gemini Decision through OpenCode Go and
writes the exact bound verdict. The panel shows `pending-approval`, `approved`,
`submitting`, `submitted`, a reconciliation state or a terminal receipt; a
receipt is never inferred from a submission reference. A veto, escalation,
missing HCS record, wrong actor, expired approval or changed terms leaves the
backend state authoritative and exposes no approval control. The browser tests
cover a wrong owner, a disconnected wallet, an expired decision, a veto, a
declined signature, a duplicate click, a pending approval restored after reload,
and a decision for another vault.

The browser test uses a simulated owner wallet. A public testnet submission requires an executor-enabled vault, the owner's approval key, and `MAKERMIND_EXECUTOR_ID`/`MAKERMIND_EXECUTOR_KEY` in the worker environment. Those are not in the dashboard. The handback records this as an owner/operator action, not as a completed public transaction.

## Shared budget and venue shift (#17, #34)

The budget panel reads the existing owner-scoped PostgreSQL ledger. It shows capacity, reserved, settled, released and available exposure plus each ledger entry. The integration test proves two independent workers contend on the owner row, only one reservation can win, a cancelled unsigned reservation is released, a repeated settlement is idempotent, and older evidence cannot replace a newer balance.

The shift panel reads the venue settlement journal. A reconciled row links the SaucerSwap reduction, the Robinhood Chain Uniswap mint and the combined HCS record. After the topic publisher submits the combined message, run the venue-shift CLI’s `verify-audit` with the returned sequence. It validates and saves the published topic and sequence for the desk. If the journal has no row, the panel says so and does not treat the standalone NFT 1103185 mint as a coordinated shift.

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
