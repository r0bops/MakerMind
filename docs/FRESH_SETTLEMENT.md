# Fresh Hedera settlement runbook

This is the remaining owner/operator step for issue #55. It is **not** a claim of
a fresh settlement. The repository's only settled Hedera reduction is the
separately labelled serial `495` run; serial `530` currently has a qualified
market and an `ESCALATE` decision, not an owner approval.

## Current read

| Field | Value |
| --- | --- |
| Network | Hedera testnet `296` |
| Market | `hedera-testnet-mmr-stable-v1`, digest `adf4ead…5f712` |
| Vault | `0.0.11721194` |
| Owner / executor | `0.0.11720073` / `0.0.11719995` |
| Position | #530, `226231396` liquidity |
| Quote | `0.5` mmrUSDC → `487391` mmrUSD, minimum `482517` |
| Market gate | `QUALIFIED`; Kraken USDC/USD is a labelled benchmark |
| Execution gate | `REFERENCE_READ_ONLY` for the mapped benchmark and `HEARTBEAT_INACTIVE` while `withdrawOnly = true` |
| Authorization | `owner-explicit-approval`; the deployed vault has `reductionNonce`, `approveReduction` and `executeReduction`, but no standing `mandate()` getter |
| Current decision | `ESCALATE`, HCS sequences `14` and `15`, no settlement |

Evidence: [qualification](evidence/hedera-qualification-2026-12-05-late.json) ·
[READY snapshot](evidence/hedera-decision-snapshot-2026-12-05-late.json) ·
[fresh decision](evidence/hedera-fresh-decision-2026-12-05.json) ·
[HCS record](evidence/hedera-decision-hcs-2026-12-05.json).

## Prerequisites

- The owner wallet controls `0.0.11720073` and can sign a Hedera testnet
  transaction. This repository does not contain that key.
- The restricted executor key for `0.0.11719995` is in the worker environment,
  never in the dashboard.
- The Analyst and Risk Officer have separately registered HCS-10 identities and
  their submit keys for the connection. The read-only ESCALATE publisher used the
  executor key; a settlement must use the two-agent v2 binding.
- The owner re-arms the vault heartbeat once a market has an independent
  reference for its exact assets.

## Steps

1. **Read-only preflight.**

   ```sh
   node packages/decision/qualify-hedera-market.mjs
   ```

   Require `qualification.status = QUALIFIED` and an independent timestamped
   reference for the actual assets. If `executionReason` is
   `REFERENCE_READ_ONLY`, keep the vault in read-only mode while qualifying
   a reference for the exact assets or a different market. If it is
   `HEARTBEAT_INACTIVE`, the owner must call `startHeartbeat(600)` on
   `0.0.11721194` first. If the reason is `MANDATE_INACTIVE`, the deployed vault
   has a standing mandate that is not active; install it. This vault currently
   reports the explicit-owner-approval path instead.

2. **Capture a fresh snapshot.** The snapshot expiry is bounded by the earliest
   quote deadline, quote age, reference age and decision-block age. The current
   policy is 120 seconds, so do this immediately before approval.

   ```sh
   node packages/decision/capture-decision-snapshot.mjs \
     '0xc3a43056a01819865bdb97b166feb0ac82e5b56019de5c747d3a3b74f7917ce0' \
     --out=/tmp/opencode/mm/fresh-snapshot.json
   ```

   Require `snapshot.status = READY` and keep `snapshot.digest`.

3. **Prepare the exact decision before publication.** The plan supplies owner,
   vault, market, snapshot, candidate, exact terms and the HCS-10 connection.
   Terms use `nonce = current reductionNonce + 1`, the exact removed liquidity,
   99% token minima and a requested deadline. Preparation and creation use
   the earliest applicable deadline, including the snapshot expiry, and encode
   the same exact `executeReduction(nonce, terms)` calldata.

   ```sh
   node packages/decision/prepare-desk-decision.mjs operator-plan.json \
     --out=/tmp/opencode/mm/prepared.json
   ```

   The output carries one reproducible `desk:…` decision ID, the v2 action
   binding, the Quant SHA-256 and Git commit, the candidate calldata, the
   evidence digest and the shared expiry.

4. **Publish the Analyst proposal and Risk Officer verdict** from their separate
   HCS-10 identities. Set `MAKERMIND_HCS_ANALYST_KEY` and `MAKERMIND_HCS_RISK_KEY`
   in the corresponding signer's environment. Use the sequence returned by the
   Analyst publication, then ask the independent AI Risk Officer to review the
   exact prepared decision.

   ```sh
   node packages/decision/publish-desk-hcs.mjs analyst /tmp/opencode/mm/prepared.json
   OPENCODE_API_KEY=... node packages/decision/review-desk-proposal.mjs \
     /tmp/opencode/mm/prepared.json --proposal-sequence="$proposal_sequence" \
     --out=/tmp/opencode/mm/prepared-verdict.json
   node packages/decision/publish-desk-hcs.mjs risk /tmp/opencode/mm/prepared-verdict.json
   ```

   The reviewer uses Gemini Decision through OpenCode Go and writes only the
   exact `RISK_VERDICT` payload. It cannot change the decision ID, candidate,
   calldata hash, Quant fingerprint, evidence digest or expiry. The
   deterministic freshness, custody, reference and mandate checks run first and
   cannot be overridden. A `VETO`, `ESCALATE`, timeout or invalid answer blocks
   submission. The publisher requires the Analyst proposal to be indexed before
   sending the verdict, and it refuses a different verdict already published for
   the same proposal. The executor re-reads both actors and the whole binding
   before signing and again before broadcast.

5. **Create the ledger decision.** The operator plan now has the published
   connection and messages:

   ```sh
   MAKERMIND_DECISIONS_DATABASE_URL=… \
   MAKERMIND_DECISIONS_OWNER=0.0.11720073 \
   MAKERMIND_EXECUTOR_ID=0.0.11719995 \
     node packages/decision/desk-executor.mjs create operator-plan.json
   ```

6. **Owner review and signature.** Open
   `/vault?decision=<decision-id>&owner=0.0.11720073&vault=0.0.11721194` and
   sign the exact numbered `approveReduction` terms. A chat phrase cannot
   authorize spend. If the snapshot expires before signing, discard the
   decision and return to step 2; do not extend or reuse the old expiry.

7. **Restricted submission and reconciliation.**

   ```sh
   MAKERMIND_DECISIONS_DATABASE_URL=… \
   MAKERMIND_EXECUTOR_ID=0.0.11719995 \
   MAKERMIND_EXECUTOR_KEY=… \
     node packages/decision/desk-executor.mjs submit <decision-id>

   MAKERMIND_DECISIONS_DATABASE_URL=… \
   MAKERMIND_EXECUTOR_ID=0.0.11719995 \
     node packages/decision/desk-executor.mjs reconcile <decision-id>
   ```

   The executor checks the snapshot digest and expiry, owner approval digest,
   current vault nonce, custody and Risk Officer record before signing and again
   before broadcast. A journaled transaction ID is the only reconciliation key.
   A timeout or relay error is `submitted-unresolved`; retry with the same frozen
   bytes, never a replacement. If the authorization expires after journaling,
   the executor records `expired-authorization` and leaves the original ID for
   reconciliation.

8. **Publish the receipt under the same decision ID.** Record the HashScan
   transaction, removed and remaining liquidity, collected amounts, budget
   impact and the decision ID in the demo/evidence. Do not replace the ESCALATE
   record until a verified receipt exists.

## Rehearsal coverage

The disposable-database drill covers mismatched HCS records, a veto, expired
snapshot evidence, a revoked/wrong owner, a duplicate worker claim, an ambiguous
relay response and a late verified receipt. See
`packages/decision/test/desk-decisions.integration.mjs`,
`packages/decision/test/desk-snapshot.integration.mjs`,
`packages/decision/test/desk-recovery.test.mjs` and
`packages/decision/test/desk-risk.test.mjs`.
