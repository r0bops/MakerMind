// Reproduce the scoped, historical usage baseline from public Hedera testnet records.
import assert from 'node:assert/strict';
import { SAUCERSWAP_COSTS } from './saucerswap-position.mjs';
import { SIGNAL_BUYER, SIGNAL_MERCHANT, validateSignalTransfer } from './signal-receipt.mjs';
import first from './fixtures/hedera-x402-signal-run.json' with { type: 'json' };
import second from './fixtures/hedera-x402-market-signal-run.json' with { type: 'json' };

const api = 'https://testnet.mirrornode.hedera.com/api/v1/';
const start = '2026-12-03T19:43:00Z';
const end = '2026-12-06T07:45:00Z';
const lower = String(Date.parse(start) / 1000) + '.000000000';
const upper = String(Date.parse(end) / 1000) + '.000000000';
const records = [];
const team = new Set(['0.0.11719995', '0.0.11720073', '0.0.11720934', '0.0.11720937']);
async function read(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Mirror Node returned HTTP ${response.status} for ${url}`);
  return response.json();
}
function record(category, at, payer, url) {
  assert.match(at, /^\d{10}\.\d{9}$/);
  assert.ok(at >= lower && at < upper);
  records.push({ category, at, payer, url });
}
const topics = [
  ['vault audit', '0.0.11720113'], ['agent coordination', '0.0.11720942'],
  ['Analyst profile', '0.0.11758207'], ['Risk Officer profile', '0.0.11758210'],
];
for (const [category, topic] of topics) {
  const path = api + 'topics/' + topic + '/messages';
  let sequence = 0;
  let after = 'gte:' + lower;
  for (;;) {
    const page = await read(path + '?limit=100&order=asc&timestamp=' + after + '&timestamp=lt:' + upper);
    for (const row of page.messages) {
      assert.ok(row.topic_id === topic && Number.isSafeInteger(row.sequence_number) && row.sequence_number > sequence);
      sequence = row.sequence_number;
      after = 'gt:' + row.consensus_timestamp;
      record(category, row.consensus_timestamp, row.payer_account_id, path + '/' + sequence);
    }
    if (!page.links.next) break;
    assert.ok(page.messages.length, 'Invalid empty Mirror Node continuation');
  }
}
for (const item of SAUCERSWAP_COSTS) {
  const url = api + 'transactions/' + item.txId;
  const tx = (await read(url)).transactions.find(row => row.nonce === 0 && row.transaction_id === item.txId);
  assert.equal(tx?.result, 'SUCCESS');
  record('LP ' + item.id, tx.consensus_timestamp, tx.transaction_id.split('-')[0], url);
}
let paidTinybars = 0n;
for (const sample of [first, second]) {
  const { transaction, amount } = sample.first.payment;
  const url = api + 'transactions/' + transaction;
  const payment = validateSignalTransfer(await read(url), { transaction, buyer: SIGNAL_BUYER, merchant: SIGNAL_MERCHANT, amount });
  record('x402 transfer', payment.timestamp, payment.feePayer, url);
  paidTinybars += BigInt(payment.amount);
}
records.sort((a, b) => a.at.localeCompare(b.at));
assert.equal(new Set(records.map(r => r.at)).size, records.length, 'Overlapping categories would double count transactions');
const counts = {};
for (const { category } of records) counts[category] = (counts[category] ?? 0) + 1;
console.log(JSON.stringify({ network: 'hedera:testnet', start, endExclusive: end,
  scopedConsensusTransactions: records.length, counts, paidTinybars: String(paidTinybars),
  teamPayers: [...new Set(records.map(r => r.payer).filter(payer => team.has(payer)))].sort(),
  otherPayers: [...new Set(records.map(r => r.payer).filter(payer => !team.has(payer)))].sort(),
  independentParticipants: null, returningIndependentOwners: null, externalDeposits: null, records }, null, 2));
