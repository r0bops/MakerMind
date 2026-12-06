// Print the historical conversion evidence for the funded desk's testnet receipts.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ROBINHOOD_SETUP_TRANSACTIONS } from './robinhood-position.mjs';
import { SAUCERSWAP_COSTS } from './saucerswap-position.mjs';

async function json(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return response.json();
}

async function ethRate({ hash }) {
  const receipt = 'https://explorer.testnet.chain.robinhood.com/api/v2/transactions/' + hash;
  const tx = await json(receipt);
  assert.equal(tx.hash, hash);
  assert.equal(tx.status, 'ok');
  assert.equal(tx.fee.type, 'actual');
  const previousMinute = Math.floor(Date.parse(tx.timestamp) / 60000) * 60 - 60;
  const iso = seconds => new Date(seconds * 1000).toISOString();
  const source = 'https://api.exchange.coinbase.com/products/ETH-USD/candles?' + new URLSearchParams({
    start: iso(previousMinute), end: iso(previousMinute + 60), granularity: '60',
  });
  const candle = (await json(source)).find(row => row[0] === previousMinute);
  assert.ok(candle && Number.isFinite(candle[4]) && candle[4] > 0, 'Missing completed ETH-USD candle');
  const price = String(candle[4]);
  assert.match(price, /^\d+(\.\d{1,6})?$/);
  const [whole, fraction = ''] = price.split('.');
  return { hash, receipt, at: tx.timestamp, nativeRaw: tx.fee.value, source, rateAt: iso(previousMinute + 60),
    microUsdNumerator: String(BigInt(whole + fraction.padEnd(6, '0'))), nativeDenominator: String(10n ** 18n) };
}

async function hbarRate({ hash, txId }) {
  const mirror = 'https://testnet.mirrornode.hedera.com/api/v1';
  const receipt = mirror + '/transactions/' + txId;
  const tx = (await json(receipt)).transactions.find(row => row.nonce === 0 && row.transaction_id === txId);
  assert.equal(tx.result, 'SUCCESS');
  assert.ok(Number.isSafeInteger(tx.charged_tx_fee) && tx.charged_tx_fee >= 0);
  const source = mirror + '/network/exchangerate?timestamp=' + tx.consensus_timestamp;
  const { current_rate: rate, timestamp } = await json(source);
  assert.ok(Number(timestamp) <= Number(tx.consensus_timestamp) && Number(tx.consensus_timestamp) < rate.expiration_time);
  assert.ok([rate.cent_equivalent, rate.hbar_equivalent].every(n => Number.isSafeInteger(n) && n > 0));
  return { hash, receipt, at: tx.consensus_timestamp, nativeRaw: String(tx.charged_tx_fee), source, rateAt: timestamp,
    microUsdNumerator: String(BigInt(rate.cent_equivalent) * 10000n), nativeDenominator: String(BigInt(rate.hbar_equivalent) * 100000000n) };
}

const evidence = {
  ETH: await Promise.all(ROBINHOOD_SETUP_TRANSACTIONS.map(ethRate)),
  HBAR: await Promise.all(SAUCERSWAP_COSTS.map(hbarRate)),
};
if (process.argv.includes('--check')) {
  const pinned = JSON.parse(await readFile(new URL('./fixtures/funded-gas-prices.json', import.meta.url), 'utf8'));
  assert.deepEqual(evidence, pinned);
  console.log('Verified historical rates and native fees for all nine testnet receipts.');
} else console.log(JSON.stringify(evidence, null, 2));
