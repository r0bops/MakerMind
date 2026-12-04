# Cross-venue liquidity shift

The shift planner requires higher observed volume on the destination and an expected gain above modeled costs. It values the two maximum Uniswap deposits using their upper-bound USD marks and checks both caps against idle destination inventory. Each venue uses its own assets. The source record ties the SaucerSwap reduction to the owner, NFT, consensus block and HCS audit. [Planner](../packages/decision/venue-shift.mjs) · [Hedera receipt verifier](../packages/decision/testnet-execution.mjs)

With the owner row locked, the coordinator records the verified source reduction and reserves the allowed destination exposure. The source position keeps the same ticks, so its bound decreases in proportion to the remaining liquidity, rounded up. The destination signing claim binds the exact mint and source receipt. The coordinator records the signed destination transaction hash before broadcast and keeps the full reservation through settlement. The finalized public destination evidence supplies the transaction and position fields for a combined HCS record. [Budget](EXPOSURE_BUDGET.md) · [Uniswap adapter](UNISWAP_VENUE_CHECK.md)

## Verified rehearsal

The run verified the existing public SaucerSwap reduction of serial `493` from `169187499` to `67675000` liquidity units. It then signed and settled a new mint on a local fork of Robinhood Chain testnet using the wallet's own mock inventory. With a modeled cap of 14 USD, the source replacement took total tracked exposure from 14 USD to 8.074001 USD, including the 0.074 USD cap reserved for Uniswap. The fork mint's exact receipt, NFT ownership and spend were reconciled. There is no combined public HCS record for the fork run. [Hedera reduction](https://hashscan.io/testnet/transaction/0xe0ffd9ca43a1d206e2ca481649f8081e6232a7f4aed9b018c0df595ef58eaed0) · [Source HCS receipt](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/10)

The range preview independently declines a proposed recenter when 0.05 quote units of modeled additional fees fall below 0.60 in modeled costs. Sepolia remains a simulated venue for this scenario. A public dual-venue run still needs a funded Uniswap position and execution on the destination testnet. [Range preview](RANGE_MANAGEMENT.md)

## Public testnet operation

Use the owner exposure ledger identified by `MAKERMIND_VENUE_SHIFT_DATABASE_URL`. The request contains the Hedera `owner`, `valuation`, `source` position and its marked `exposure`, `destination` with `idle` token balances and `usdUpperMarks`, comparative `activity`, `expectedGain`, `totalCost`, and exact Uniswap `mint` terms. In the mint, set `owner` to the EVM address resolved from the same Hedera owner. Use decimal strings for token and micro-USD units. `reduction-proof.json` is the actual Hedera reduction plan and companion signed receipt data used by `testnet-execution.mjs inspect`.

```sh
node packages/decision/venue-shift-testnet.mjs plan request.json > plan.json
node packages/decision/venue-shift-testnet.mjs stage plan.json reduction-proof.json > staged.json
node packages/decision/venue-shift-testnet.mjs mint plan.json staged.json > mint.json
node packages/decision/venue-shift-testnet.mjs journal plan.json staged.json signed-transaction.txt
node packages/decision/venue-shift-testnet.mjs reconcile plan.json staged.json
```

Read `staged.json` before requesting the mint. If Permit2 approvals are pending, use the approved owner wallet to submit the exact transactions in `preflight.approvals`. After `mint` returns `SIGNING`, sign its exact `transaction` offline for chain `46630`, and record the raw signed hex in a local `signed-transaction.txt` file. Run `journal` before broadcasting those exact bytes. Keep the signed file until settlement so an interrupted submission can retry the same transaction. `reconcile` retrieves the journaled hash, requires a finalized Robinhood receipt, and returns the combined Hedera `hcs` payload for the authorized topic publisher.

### Record the verified shift on Hedera

After reconciliation, prepare and keep the unsigned request. This rechecks the finalized Robinhood receipt, the recorded exposure settlement, and the signed source message on the Hedera testnet topic. It uses the source message's payer and limits the network fee to 1 test HBAR on a topic with no custom fees.

```sh
(set -C; node packages/decision/venue-shift-testnet.mjs prepare-audit plan.json staged.json > audit.json)
```

Confirm the topic, payer and message in `audit.json`. From `packages/decision`, an authorized executor can submit that saved transaction using the same `MAKERMIND_EXECUTOR_KEY` that controls the source topic.

```sh
node --input-type=module - /absolute/path/to/audit.json <<'JS'
import { readFileSync } from 'node:fs';
import { Client, PrivateKey, TopicMessageSubmitTransaction, Transaction } from '@hiero-ledger/sdk';

const audit = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const key = PrivateKey.fromStringECDSA(process.env.MAKERMIND_EXECUTOR_KEY ?? '');
const tx = Transaction.fromBytes(Buffer.from(audit.unsignedTransaction, 'base64'));
if (audit.network !== 'hedera:testnet' || !(tx instanceof TopicMessageSubmitTransaction) ||
    key.publicKey.toStringRaw() !== audit.submitPublicKey || tx.topicId.toString() !== audit.topic ||
    tx.transactionId.accountId.toString() !== audit.payer || tx.transactionId.toString() !== audit.transactionId ||
    Buffer.from(tx.message).toString('utf8') !== audit.message || tx.maxTransactionFee.toTinybars().toString() !== '100000000') {
  throw new Error('The saved audit transaction or signing key differs from the prepared request');
}
const client = Client.forTestnet().setOperator(audit.payer, key).setDefaultRegenerateTransactionId(false);
try {
  const response = await tx.execute(client);
  const receipt = await response.getReceipt(client);
  console.log(JSON.stringify({ transactionId: audit.transactionId, sequence: receipt.topicSequenceNumber.toString() }));
} finally {
  client.close();
}
JS
```

Keep `audit.json`. If the response is lost, look up its transaction ID and recover the sequence before preparing a replacement. A retry within the validity period must use the same saved transaction ID. From the repo root, verify the published sequence once Mirror Node indexes it.

```sh
node packages/decision/venue-shift-testnet.mjs verify-audit plan.json staged.json <sequence>
```

The verifier returns the source HCS message, both transaction hashes, and the combined HCS message link. [Hedera message submission](https://docs.hedera.com/native/consensus/submit-message)

Set `MAKERMIND_VENUE_SHIFT_DATABASE_URL` and `MAKERMIND_VENUE_SHIFT_ACTIVITY_OWNER` on the dashboard. The latter is the same owner ID used by the exposure ledger. A reconciled public mint records one portfolio change with links to the Hedera reduction and the Robinhood deposit. The displayed USD amount is the exposure reserved for the new position.

Start a fresh Robinhood fork and point the test at a disposable PostgreSQL database. The source receipt inspection uses public Hedera testnet data.

```sh
anvil --fork-url https://rpc.testnet.chain.robinhood.com --chain-id 46630 --host 127.0.0.1 --port 8556
MAKERMIND_VENUE_SHIFT_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres \
  node --test packages/decision/test/uniswap-v4-fork.integration.mjs
```
