# Market qualification and live execution guards

This document covers the code added for issues #63–#67. It is the bridge between
the read-only live decision in [LIVE_DECISION.md](LIVE_DECISION.md) and a
funded, owner-authorized Hedera settlement.

The authority order does not change: the Analyst proposes, the deterministic
Quant scores, the Risk Officer approves or vetoes, the owner approves exact
terms, and the restricted executor submits through `MandateVault`. A model
output is only a recommendation.

## #63 Qualified Hedera testnet market

`packages/decision/hedera-market.mjs` is the allowlisted market configuration.
It verifies the factory, router, position manager, NFT collection, pool, fee
tier, token IDs and decimals, owner, executor and funded vault custody. The
shape is versioned; `marketDigest()` changes if any identity changes.

The original SaucerSwap WHBAR/USDC candidate `0.0.9283328` is rejected. At the
recorded block it priced WHBAR near `1.78` USDC while Kraken quoted about
`0.043` USD/HBAR. The qualified demo market is the isolated mmrUSDC/mmrUSD pool:

| Field | Value |
| --- | --- |
| Market | `hedera-testnet-mmr-stable-v1` |
| Tokens | mmrUSDC `0.0.11721057`, mmrUSD `0.0.11721058`, both 6 decimals |
| Factory / pool / fee | `0.0.1197038` / `0.0.11721059` / `3000` |
| Router / manager / NFT | `0.0.1414040` / `0.0.1308184` / `0.0.1310436` |
| Vault / owner / executor | `0.0.11721194` / `0.0.11720073` / `0.0.11719995` |
| Independent reference | Kraken USDC/USD, mapped at par as a **labelled benchmark** for the mock stables |
| Quote size | `0.5` mmrUSDC (`500000` base units) |
| Policy | 300 bps divergence, 80 bps quote impact, 120 s reference/quote age, ten HBAR gas budget |
| Authorization | `owner-explicit-approval` on the deployed vault; `reductionNonce` is readable, `mandate()` is not exposed |

This is a benchmark, not a claim that the test tokens are real USDC. The reference
policy is frozen in `VERIFIED_MARKET.reference` and `policy`: Kraken USDC/USD at
par for the mock stables, a 300 bps divergence limit and 120-second freshness.
The reference source must remain independent of the executable SaucerSwap quote.
The 5 December 2026 live report is
[hedera-qualification-2026-12-05.json](evidence/hedera-qualification-2026-12-05.json).
A later read records the provider observation and fetch times separately in
[hedera-qualification-2026-12-05-late.json](evidence/hedera-qualification-2026-12-05-late.json):
the mock pair remains qualified, the vault is withdraw-only, and the explicit
owner-approval path is labelled.

The market gate and the execution gate are separate. The report says
`QUALIFIED` because the pool, quote, reference and custody pass. It also says
`executionReady: false` / `HEARTBEAT_INACTIVE` because the owner must call
`startHeartbeat(600)` before the restricted executor can take new risk. The
funded position remains in owner custody while the vault is withdraw-only.

Reproduce:

```sh
node packages/decision/qualify-hedera-market.mjs
```

The command is read-only, exits non-zero only when the market policy fails, and
prints the owner action needed when the vault heartbeat is inactive.

## #64 Block-pinned decision snapshot

`packages/decision/decision-snapshot.mjs` builds one evidence object from:

1. A successful swap receipt and its verified pool `Swap` log.
2. The pool state (sqrt price, tick, liquidity, tokens, fee) at a declared
   decision block.
3. Vault custody (NFT serial, owner, tick bounds, remaining liquidity and
   token amounts) at the same block.
4. A size-specific executable SaucerSwap quote at the same block.
5. An independent reference with its own observation timestamp.

The trigger block and decision block are both recorded when they differ. The
snapshot includes normalized integer units, source IDs, provider observation and
fetch times, provenance, expiry and a stable SHA-256 digest over the pinned
evidence. The current vault read is kept in `display.currentVault` with its own
timestamp and is deliberately excluded from the digest. The snapshot expiry is
the earliest of the executable quote deadline, quote age, independent-reference
age and decision-block age. Kraken's ticker has no provider timestamp, so the
response time is recorded as `observedAt` with `observationKind = fetch-time`;
the later capture time is kept separately as `fetchedAt`.

Ingestion is idempotent in the existing PostgreSQL decision ledger:
`attachDeskSnapshot()` returns the same row for the same digest and rejects a
different snapshot once one is attached. `createDeskDecision()` includes the
snapshot digest, candidate ID, market ID and Quant fingerprint in the decision
ID. A failed gate (`HOLD`) produces a `vetoed` row with an attributable reason;
it cannot be approved, claimed or submitted.

Capture a live snapshot from a real swap receipt:

```sh
node packages/decision/capture-decision-snapshot.mjs \
  '0.0.11721056@1796345400.770323397' \
  --out=docs/evidence/hedera-decision-snapshot-2026-12-05.json
```

The example report binds trigger block `43899636` and decision block `43964965`,
the funded position #530, the executable quote and the Kraken benchmark. Its
snapshot digest is
`0865fc08ad450211583cf70e2e3a57c1c015abaf934f8c30033d0cd78e41ef69`; the report is
[hedera-decision-snapshot-2026-12-05.json](evidence/hedera-decision-snapshot-2026-12-05.json).
The later READY capture is
[hedera-decision-snapshot-2026-12-05-late.json](evidence/hedera-decision-snapshot-2026-12-05-late.json)
with digest `9a45eebf50b944a1ac00162bfd1ff685729bbee843cf6792ae7933fff00550aa`.
It records `observedAt` and `fetchedAt` separately for the quote and reference,
the trade/pool/custody/quote provenance, the quote deadline and snapshot expiry.
Tests cover a missing/unindexed pool log, mismatched custody, stale and future
references, inconsistent blocks, duplicate receipts, provider observation/fetch
time, snapshot expiry after approval and a failed-gate veto.

## #65 Risk Officer verdict and exact owner approval

`packages/decision/desk-risk.mjs` uses a v2 HCS-10 binding. The Analyst
proposal and Risk Officer verdict must both carry the same:

- decision ID, owner, vault, network, nonce and exact reduction terms;
- chosen candidate and expected execution calldata;
- Quant source fingerprint, including the Git commit;
- snapshot evidence digest;
- expiry, normalized to ISO 8601 UTC for the binding and storage.

The expiry is the earliest of the snapshot, quote/reference observation windows,
exact action deadline and any standing mandate deadline. The same value is stored
in PostgreSQL, included in the decision ID and v2 HCS-10 action binding, and shown
in the owner wallet review. The executor validates the snapshot digest and expiry
at creation, before signing and again before broadcast. An authorization that
expires after the transaction is journaled enters the reconciliation path as
`expired-authorization`; it is not re-signed or replaced.

The actor is attached from the verified HCS-10 connection, not the message
body, so a substituted operator ID cannot pass. The Analyst and Risk Officer
publish `PROPOSAL` and `RISK_VERDICT` messages with the v2 binding:

```js
import { deskActionBinding } from './coordination.mjs';
import { prepareDeskDecision } from './desk-preparation.mjs';

const prepared = prepareDeskDecision({ owner, vault, market, snapshot, candidate, terms, mandate, coordination });
// prepared.decision.id is the reproducible desk:… decision ID.
// prepared.proposal is the exact Analyst payload.
// prepared.verdict(proposalSequence) is the exact Risk Officer payload.
```

`prepare-desk-decision.mjs` writes the same values before publication, so the
Analyst and Risk Officer never compute their own decision ID or expiry. The
payload carries the candidate, calldata, nonce, evidence digest, Quant SHA-256
and commit, and the shared expiry.

`desk-executor.mjs` requires a persisted affirmative risk record and re-reads
the live HCS record:

1. Before freezing or signing the transaction.
2. Again immediately before the first broadcast.

`reductionContext()` rechecks the chain, vault owner, executor, withdraw-only
state, live position custody, mandate size, nonce, deadline and the exact
`approvedReduction` digest. The next approval uses `reductionNonce + 1`.
After owner approval, submission requires the decision nonce to equal the
vault's current `reductionNonce`. A veto, missing record, expired verdict, changed
terms, wrong signer or changed calldata stops execution. The owner's approval
and revocation authority remain on chain; the executor key never enters the
dashboard.

The deployed vault `0.0.11721194` exposes `reductionNonce` and the exact
`approveReduction`/`executeReduction` pair but no standing `mandate()` getter.
The executor therefore supports two explicit modes: a standing mandate plus the
owner approval when the getter is present, or **owner-explicit approval** with
the same nonce, digest and custody checks when it is not. The qualification
report labels the mode and never invents a mandate.

## #66 Submission reconciliation

`packages/decision/desk-recovery.mjs` classifies a journaled submission as:

| State | Meaning | Safe action |
| --- | --- | --- |
| `pending-consensus` | The transaction ID is still inside its validity window and no receipt is indexed | Re-broadcast the same frozen bytes and transaction ID |
| `indexing-delay` | The validity window passed but the Mirror Node grace period has not | Wait and reconcile the original ID |
| `unresolved-lookup` | The relay or Mirror lookup failed | Wait; do not replace |
| `expired-submission` | No receipt after the validity and indexing windows | Verify the original ID manually; do not replace |
| `confirmed-success` | A verified receipt settled the exact action | Show the settlement |
| `confirmed-failure` | A verified receipt reverted or failed | Show the failure; do not execute again |
| `pending-journal` | A worker claimed the decision but saved no bytes | Release the stale claim; no chain action could exist |
| `missing-journal` | A submitted row has no saved bytes | Stop and investigate |

Every success is checked against the vault, caller, exact calldata and one
`PositionReduced` event, then reconciled to the serial, removed/remaining
liquidity and collected amounts. The decision panel shows those reconciled
values only when the verified receipt contains them. A duplicate response,
timeout or relay error
after journaling is recorded as `submitted-unresolved`; the original
transaction ID remains the only reconciliation key. A late success is accepted
and never triggers a replacement.

The integration tests prove two workers claim one authorization, only one
transaction is journaled, a crash before journaling is recovered without a
chain action, and a terminal revert settles as failed only after the exact
receipt is verified.

## #67 Browser trader fee preflight

`packages/decision/hedera-fee.mjs` is shared by the funding and trader pages.
Before MetaMask signs, the page confirms:

- Hedera testnet chain `296` and the selected account;
- the exact signer for the action (LP owner, restricted executor or trader);
- a fresh `eth_gasPrice` at or below the demo cap;
- enough HBAR for `gas * gasPrice + value` with an actionable message;
- a quote deadline outside the minimum signing window.

The trader refreshes the quote, action calldata, minimum output, gas limit and
deadline before signing. A changed quote is rejected. A returned transaction
hash is saved in `localStorage` and survives a reload; while it is pending, the
page shows the HashScan link and refuses another submission. Mirror lag leaves
the pending link in place, and a failed receipt shows the failure instead of
offering a replacement.

Playwright covers low HBAR, a changed quote, a relay rejection, a reload during
Mirror lag and the exact fee fields passed to `eth_sendTransaction`. The trader
wallet is separate from the LP owner.

The capped live trade is receipt
[0xc3a43056…7ce0](https://hashscan.io/testnet/transaction/0xc3a43056a01819865bdb97b166feb0ac82e5b56019de5c747d3a3b74f7917ce0),
block `43962483`: exactly `500000` mmrUSDC in, `487947` mmrUSD out, minimum
`478188`. The detailed record is
[hedera-trader-0.5-2026-12-05.json](evidence/hedera-trader-0.5-2026-12-05.json).
The preview correctly returns `HOLD` for that receipt because it is older than
the two-minute decision window; the receipt is the trader-flow proof, not a new
actionable quote.

## Verification

```sh
npm test --prefix packages/decision
MAKERMIND_TEST_DATABASE_URL=postgresql://makermind:makermind-test@127.0.0.1:55432/makermind_test \
  npm run test:decisions --prefix packages/decision
npm run verify:hedera-scores --prefix packages/decision docs/evidence/hedera-fresh-decision-2026-12-05.json
npm test --prefix packages/dashboard
node packages/decision/qualify-hedera-market.mjs
```

The funded vault remains owner-recoverable. A market-qualified quote is not a
settlement, and an ESCALATE or HOLD decision is not an owner approval.
