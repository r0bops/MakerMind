// Recover the original, already journaled testnet transaction after its node
// receipt expires. An unindexed ID can still be queried at the original node.
import { AccountCreateTransaction, AccountUpdateTransaction, TopicCreateTransaction, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';

async function mirror(path) {
  const res = await fetch('https://testnet.mirrornode.hedera.com/api/v1/' + path, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Could not reconcile the Hedera provisioning transaction');
  return res.json();
}

export async function historicalProvisionReceipt(txId, payer, tx, query = mirror) {
  const match = /^(0\.0\.[1-9]\d*)@(\d+)\.(\d{1,9})$/.exec(txId);
  if (!match || match[1] !== payer) throw new Error('The journaled transaction payer differs from the provisioning operator');
  const id = payer + '-' + match[2] + '-' + match[3].padStart(9, '0');
  const page = await query('transactions/' + id);
  if (!page) return null;
  const parents = page.transactions.filter(row => row.transaction_id === id && row.nonce === 0 && row.scheduled === false && row.result !== 'DUPLICATE_TRANSACTION');
  if (parents.length !== 1 || parents[0].result !== 'SUCCESS') throw new Error('The journaled provisioning transaction has no unique successful parent');
  const row = parents[0];
  if (!/^0\.0\.[1-9]\d*$/.test(row.entity_id) || !/^\d+\.\d{9}$/.test(row.consensus_timestamp)) throw new Error('Missing consensus identity for the provisioning receipt');
  if (tx instanceof AccountCreateTransaction && row.name === 'CRYPTOCREATEACCOUNT') {
    const account = await query('accounts/' + row.entity_id);
    if (account?.account === row.entity_id && account.deleted === false && account.created_timestamp === row.consensus_timestamp &&
        account.key?._type === 'ECDSA_SECP256K1' && account.key.key === tx.key.toStringRaw()) return { accountId: row.entity_id };
  }
  if (tx instanceof TopicCreateTransaction && row.name === 'CONSENSUSCREATETOPIC') {
    const topic = await query('topics/' + row.entity_id);
    if (topic?.topic_id === row.entity_id && topic.deleted === false && topic.created_timestamp === row.consensus_timestamp &&
        topic.memo === tx.topicMemo) return { topicId: row.entity_id };
  }
  if (tx instanceof AccountUpdateTransaction && row.name === 'CRYPTOUPDATEACCOUNT' && row.entity_id === tx.accountId.toString()) {
    const account = await query('accounts/' + row.entity_id);
    if (account?.account === row.entity_id && account.deleted === false && account.memo === tx.accountMemo) return { accountId: row.entity_id };
  }
  if (tx instanceof TopicMessageSubmitTransaction && row.name === 'CONSENSUSSUBMITMESSAGE' && row.entity_id === tx.topicId.toString()) {
    const message = await query('topics/messages/' + row.consensus_timestamp);
    if (message?.payer_account_id === payer && message.topic_id === row.entity_id && message.consensus_timestamp === row.consensus_timestamp &&
        Number.isSafeInteger(message.sequence_number) && message.sequence_number > 0 && message.message === Buffer.from(tx.message).toString('base64')) {
      return { topicSequenceNumber: message.sequence_number };
    }
  }
  throw new Error('The historical transaction does not match the expected provisioning operation');
}
