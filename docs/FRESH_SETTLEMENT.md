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

## Run an evaluation from the dashboard

On `/desk?view=pressure`, a newly confirmed funded buy starts one LP evaluation. The pressure journal reserves its request ID, and the decision worker verifies that swap as the trigger. Reopening the same run follows its existing evaluation. The swap receipt and any later LP settlement have separate links.

For a standalone check, select **Run evaluation** under **Evaluate the funded Hedera position** on the desk or `/demo`.
The worker verifies the trigger receipt and reads the current position, pool and executable quote
at one new Hedera testnet block. The mapped Kraken benchmark produces a read-only HOLD.
The result URL retains the request, decision ID and observed block across reloads.

Compose runs the decision worker alongside the dashboard. For a standalone installation,
run `node packages/decision/desk-evaluation-worker.mjs` with the same
`MAKERMIND_DECISIONS_DATABASE_URL` as the dashboard. An executable market also needs
the scoring Git commit, the model service, the two registered HCS identities and the restricted
executor credentials in the worker environment. Set `MAKERMIND_GIT_COMMIT` to the full
deployed revision when building without Git metadata.

An eligible reduction appears for owner review after the indexed HCS proposal and approval
match the exact terms. Open **Review and sign exact terms** with the vault owner's wallet.
The worker monitors approval and reconciles the original transaction. The evaluation links
the owner approval and settlement receipt as they become available.

### Autonomous reductions in the worker

The funded #530 deployment uses exact owner approval. The worker also supports
`executeMandateReduction` for a separately verified, mandate-capable testnet
vault and an eligible reference for its actual assets. A worker operator can
pin one position with `MAKERMIND_AUTONOMOUS_POSITION=<vault-ID>:<NFT-serial>`.
That setting grants no onchain permissions and does not select a different
market or turn the #530 benchmark into an executable reference.

In this demo mode the owner installs a reduction-only mandate. The worker
accepts up to 5% of position liquidity, one action per day, and at most ten
minutes of remaining validity. The contract enforces its vault-level limits.
The worker restricts the NFT serial and records one submission per grant expiry
in PostgreSQL. Use a dedicated position if isolation from other NFTs in the
same vault is required. Only a positive Quant score and an exact, independently
published Risk approval can advance the decision. The executor checks custody,
current authority and a simulated contract call again before signing and relay.
A restart reconciles the original Hedera transaction ID.

Before publishing, the worker may refresh a stale market read twice in a
one-minute window. Custody or authority failures stop the run. An unavailable
binding or a risk veto cannot be cleared by refreshing the quote.

The read-only HCS publishers support an offline preflight. Run `node packages/decision/publish-hedera-decision-hcs.mjs --check` for the recorded Hedera decision or `node packages/decision/publish-live-decision-hcs.mjs --check` for the Robinhood observation. Both proposal and risk payloads carry the scoring version, digest, full commit, and a hash of the saved decision. The preflight checks the scoring files at that Git revision and the single-message size limit. Publication time and observation time are separate.

## Optional dedicated testnet agent pair

The hosted hackathon desk uses the shared Analyst and Risk Officer. An operator running a worker for a specific funded market can provision separate Hedera accounts and a connection topic. Provisioning uses the operator’s testnet HBAR for two initial balances of 5 HBAR each and registration fees.

1. Set the testnet funding operator environment as described in the coordination setup. Choose a new journal prefix in a private directory outside the checkout. Run `node packages/decision/testnet-coordination.mjs "$JOURNAL_PREFIX" --desk "$OWNER_ID" "$VAULT_ID"`. Reuse that prefix and scope when resuming. The original topic creation ID stays in `$JOURNAL_PREFIX.connection.json`. After an interruption, the command checks the original ID on the testnet Mirror Node. A new journal can resubmit the exact operation under the same ID during its validity window. Expired IDs and older ID-only journals support receipt lookup only. It writes the verified connection to `$JOURNAL_PREFIX.desk-connection.json`. Append `--with-profiles` to publish and verify both role profiles in the same run. Each role pays its own Hedera fees. The command checks both accounts and any required keys before publishing a profile.
2. Resume the same command with `HEDERA_NETWORK=testnet` and the original owner, vault and journal prefix. Once the connection exists, resuming reads it from the manifest and verifies the public HCS registration. Already published profiles only require public reads. Missing profiles use their role’s private journal key. The two account IDs, UAIDs and profile topics are written to `$JOURNAL_PREFIX.profiles.json`.
3. Set `MAKERMIND_DESK_ROLE_JOURNAL` to the original private journal prefix for the decision worker. The worker opens its public desk manifest and checks each role key against its HCS registration before requesting owner review. Each HCS publisher receives its own role key. Operators using separate key management can instead set `MAKERMIND_DESK_HCS_CONNECTION` to the manifest and supply the two existing role-specific environment variables. The worker checks its owner and vault against the funded market it actually read, then verifies the connection against the Mirror Node. A dedicated decision ID binds the connection and both actors. The funded evaluation panel links the two accounts and topic.

For a local Compose worker, use the optional overlay after provisioning. The host files must be readable by the container's `node` user (UID 1000). The overlay mounts the public connection and two private keys read-only into the decision worker.

```sh
MAKERMIND_DESK_JOURNAL_HOST_PREFIX="$JOURNAL_PREFIX" docker compose -f compose.yaml -f compose.desk-agents.yaml up -d decision-worker
```

The shared onboarding flow provisions no new agent accounts. A dedicated worker still needs a configured, funded market, a verified restricted executor and an eligible reference to submit reductions.

### Can a second venue price the #530 assets?

At Hedera testnet block 43997376, the V1 factory returned no mmrUSDC/mmrUSD pair, and the only V2 match across the checked tiers was the execution pool itself. The public SaucerSwap catalogs listed 875 V1 pools and 41 V2 pools. Only the execution pool listed either token, so these catalogs supplied no two-hop benchmark route. Other venues and independent feeds remain outside this check. The #530 vault was withdraw-only and the Kraken USDC/USD benchmark remained read-only. [Block and market discovery](evidence/hedera-reference-venues-2026-12-06.json)

Run `node packages/decision/qualify-hedera-market.mjs` to refresh the result. A newly discovered route still requires evidence of price independence, depth and freshness. Discovery alone cannot authorize a trade.

### Separate WHBAR / USDC testnet candidate

At Hedera block 43997528, SaucerSwap V1 and V2 both quoted the same WHBAR and Circle testnet USDC tokens. For 0.05 USDC, V1 quoted 1.01194662 WHBAR and V2 quoted 1.01853834 WHBAR, a 65 bps difference. At 0.50 USDC the difference reached 453 bps, above the 300 bps limit. Against the V2 spot price at the same block, the 0.05 USDC quote lost 75 bps including fees and price impact, within the 80 bps limit. The 0.50 USDC quote lost 616 bps. The reverse V2 quote returned an HTS association error at both tested sizes.

Rerun the qualification command and inspect `whbarUsdcCandidate.sizes` before proposing a separate position. These observations expire. Position #530 holds mmrUSDC/mmrUSD. Using WHBAR/USDC requires its own funded position, a reference approved by the owner, and matching vault terms. [Pinned quotes, pool identities and V1 reserve timestamp](evidence/hedera-whbar-usdc-size-quotes-2026-12-06.json)

### Publish existing desk registrations to hosted onboarding

Create a directory containing only public testnet manifests from the provisioning command. For each desk, copy its completed `.desk-connection.json` to that directory as `<owner-id>--<vault-id>.desk-connection.json`. Mount the directory read-only on the dashboard and set `MAKERMIND_DESK_PUBLIC_REGISTRY` to its path in that process. With Docker Compose, set `MAKERMIND_PUBLIC_DESKS_SOURCE` to the absolute host directory. The default public-desks volume starts empty. The directory opts those public accounts and topics into the hosted desk selector. Keep role journals and signing keys on the worker. A worker configured with the same registry requires an exact owner/vault match. Single-desk workers can continue using their existing connection manifest and role journal.

Open **Your agents** on `/onboard` to choose a registered desk. Its read-only link uses `/desk/live?owner=<owner-id>&vault=<vault-id>`. The page loads that registration again on refresh. An unregistered pair shows pending. To include the executor account in the public display, include the operator-verified numeric `executor` in the public copy. The worker checks it against the vault executor when using that copy.
