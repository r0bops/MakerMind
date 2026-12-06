import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFundedDesk } from '../funded-desk.mjs';

import { readSaucerswapGas } from '../saucerswap-position.mjs';
import { readRobinhoodGas } from '../robinhood-position.mjs';
import { id } from 'ethers';
import { historicalGasCost, positionSwapCosts, receiptSwapCount } from '../funded-gas.mjs';
import eth from '../../dashboard/test/fixtures/robinhood-position.json' with { type: 'json' };
import hbar from '../../dashboard/test/fixtures/saucerswap-position.json' with { type: 'json' };

const robinhood = {
  status: 'live', stale: false, source: 'rpc', network: { name: 'Robinhood Chain testnet', chainId: '46630' },
  pair: { label: 'USDG / TSLA' }, asOf: { block: '161055906' }, readAt: '2026-12-04T21:40:00.000Z',
  valuation: { quote: 'USDG', lpTotalRaw: '4489', holdRaw: '4489', lpFeesRaw: '0', differenceRaw: '0' },
  costs: { status: 'complete', native: { wei: '9897400000000', eth: '0.000009897400000000' } },
  evidence: { transaction: 'https://explorer.testnet.chain.robinhood.com/tx/0x11f1' },
};
const saucerswap = {
  status: 'live', stale: false, source: 'rpc', network: { name: 'Hedera testnet', chainId: '296' },
  pair: { label: 'USDC / tSTOCK' }, asOf: { block: '43935979' }, readAt: '2026-12-04T21:40:00.000Z',
  valuation: { quote: 'USDC', totalReturnRaw: '9999998', holdRaw: '10000000', lpFeesRaw: '0', collectedRaw: '5999998', differenceRaw: '-2' },
  costs: { status: 'complete', native: { tinybar: '159033672', hbar: '1.59033672' } },
  evidence: { mint: 'https://hashscan.io/testnet/transaction/0x1808' },
};

test('the desk total sums only configured funded venues at stable par', () => {
  const desk = buildFundedDesk({ robinhood, saucerswap, now: Date.UTC(2026, 11, 4, 21, 40, 0) });
  assert.equal(desk.source, 'live-testnet');
  assert.equal(desk.simulated, false);
  assert.equal(desk.total.valueRaw, '10004487');
  assert.equal(desk.total.holdRaw, '10004489');
  assert.equal(desk.total.differenceRaw, '-2');
  assert.equal(desk.total.differencePct, '-0.000019');
  assert.equal(desk.total.feesRaw, '0');
  assert.equal(desk.total.collectedRaw, '5999998');
  assert.equal(desk.total.formatted.value, '10.004487');
  assert.equal(desk.total.formatted.difference, '-0.000002');
  assert.equal(desk.venues.find((venue) => venue.id === 'ethereum').status, 'not-configured');
  assert.equal(desk.venues.find((venue) => venue.id === 'ethereum').valueRaw, null);
  assert.equal(desk.total.costs.length, 2);
  assert.equal(desk.total.net.status, 'missing-conversion');
  assert.equal(desk.conversion.basis, 'par');
  assert.match(desk.notes[0], /simulated desk-engine balances are not included/);
});

test('the desk total equals the venue values and does not add collected proceeds twice', () => {
  const desk = buildFundedDesk({ robinhood, saucerswap, now: Date.UTC(2026, 11, 4, 21, 40, 0) });
  const venueSum = BigInt(desk.venues.find((venue) => venue.id === 'robinhood').valueRaw) +
    BigInt(desk.venues.find((venue) => venue.id === 'saucerswap').valueRaw);
  assert.equal(BigInt(desk.total.valueRaw), venueSum);
  assert.equal(BigInt(desk.total.holdRaw), BigInt(robinhood.valuation.holdRaw) + BigInt(saucerswap.valuation.holdRaw));
  assert.notEqual(BigInt(desk.total.valueRaw), venueSum + BigInt(saucerswap.valuation.collectedRaw));
  assert.notEqual(BigInt(desk.total.differenceRaw), BigInt(desk.total.valueRaw) - BigInt(desk.total.holdRaw) + 2n);
});

test('one unavailable venue makes the desk total partial instead of zero', () => {
  const desk = buildFundedDesk({ robinhood, saucerswap: { ...saucerswap, status: 'unavailable', valuation: null },
    now: Date.UTC(2026, 11, 4, 21, 40, 0) });
  assert.equal(desk.status, 'partial');
  assert.equal(desk.total.valueRaw, null);
  assert.equal(desk.total.holdRaw, null);
  assert.equal(desk.total.differenceRaw, null);
  assert.equal(desk.venues.find((venue) => venue.id === 'saucerswap').valueRaw, null);
  assert.equal(desk.venues.find((venue) => venue.id === 'robinhood').valueRaw, '4489');
});

test('a cached venue marks the desk total cached while keeping its original block', () => {
  const desk = buildFundedDesk({ robinhood: { ...robinhood, status: 'cached', stale: true, source: 'cache' }, saucerswap,
    now: Date.UTC(2026, 11, 4, 21, 40, 0) });
  assert.equal(desk.status, 'cached');
  assert.equal(desk.venues.find((venue) => venue.id === 'robinhood').asOf.block, robinhood.asOf.block);
  assert.equal(desk.total.valueRaw, '10004487');
});

test('no configured positions produce no fabricated desk total', () => {
  const desk = buildFundedDesk({ now: Date.UTC(2026, 11, 4, 21, 40, 0) });
  assert.equal(desk.status, 'partial');
  assert.equal(desk.total.valueRaw, null);
  assert.equal(desk.total.holdRaw, null);
  assert.equal(desk.total.differenceRaw, null);
  assert.equal(desk.venues.find((venue) => venue.id === 'ethereum').status, 'not-configured');
});

test('historical conversion requires each observed receipt and native fee to match', () => {
  assert.equal(historicalGasCost('ETH', eth.costs).microUsd, 15338n);
  assert.equal(historicalGasCost('HBAR', hbar.costs).microUsd, 80483n);
  const duplicate = [...eth.costs.transactions];
  duplicate[1] = duplicate[0];
  assert.equal(historicalGasCost('ETH', { ...eth.costs, transactions: duplicate }), null);
  const changed = structuredClone(hbar.costs);
  changed.transactions[1].tinybar = '1';
  assert.equal(historicalGasCost('HBAR', changed), null);
  assert.equal(historicalGasCost('HBAR', { ...hbar.costs, status: 'partial' }), null);
  const r = { ...robinhood, net: { status: 'converted', netRaw: '-15338' } };
  const s = { ...saucerswap, net: { status: 'converted', netRaw: '-80485' } };
  assert.equal(buildFundedDesk({ robinhood: r, saucerswap: s }).total.net.afterGasRaw, '-95823');
  assert.equal(buildFundedDesk({ robinhood: r, saucerswap }).total.net.afterGasRaw, undefined);
});

test('fees are charged to a position only for its own setup transactions', async () => {
  const [tx] = eth.costs.transactions;
  const readEth = hash => readRobinhoodGas(async () => ({ transactionHash: hash, status: '0x1',
    gasUsed: '0x2', effectiveGasPrice: '0x3' }), [tx]);
  assert.equal((await readEth(tx.hash)).wei, 6n);
  assert.deepEqual((await readEth('0x' + 'f'.repeat(64))).missing, [tx.hash]);

  const [item] = hbar.costs.transactions;
  const parent = { transaction_id: item.txId, nonce: 0, scheduled: false, result: 'SUCCESS', charged_tx_fee: 10 };
  const readHbar = transactions => readSaucerswapGas(async () => ({ transactions }), [item]);
  const unrelated = { ...parent, transaction_id: '0.0.1-1000000000-000000001' };
  const child = { ...parent, nonce: 1 };
  assert.equal((await readHbar([unrelated, child, parent])).tinybar, 10n);
  for (const rows of [[child], [unrelated], [parent, parent], [{ ...parent, scheduled: true }]]) {
    assert.deepEqual((await readHbar(rows)).missing, [item.txId]);
  }
});

test('replay, unpinned or wrong-chain positions cannot contribute to the funded total', () => {
  for (const change of [{ source: 'replay' }, { simulated: true }, { asOf: null }, { network: { chainId: 1 } }]) {
    const desk = buildFundedDesk({ robinhood: { ...robinhood, ...change }, saucerswap });
    assert.equal(desk.status, 'partial');
    assert.equal(desk.venues[0].status, 'unavailable');
    assert.equal(desk.venues[0].costs, null);
    assert.equal(desk.total.valueRaw, null);
    assert.equal(desk.total.holdRaw, null);
    assert.equal(desk.total.net.afterGasRaw, undefined);
    assert.equal(desk.venues[1].valueRaw, saucerswap.valuation.totalReturnRaw);
  }
});

test('tracked costs require complete swap logs and reconciled data spend for the same LP', () => {
  const hash = '0x' + '1'.repeat(64), blockHash = '0x' + '2'.repeat(64), address = '0x' + '3'.repeat(40);
  const receipt = { transactionHash: hash, status: '0x1', blockHash, logs: [
    { address, topics: [id('Transfer(address,address,uint256)')] }] };
  const costs = r => positionSwapCosts([{ hash, swapCount: receiptSwapCount(hash, r) }]);
  const clean = costs(receipt);
  assert.equal(clean.feeRaw, '0');
  const asOf = { ...saucerswap.asOf, consensusTimestamp: '1796549654.807245682' };
  const s = { ...saucerswap, vault: '0.0.1', nft: '0.0.2', serial: '493', asOf,
    costs: { ...saucerswap.costs, swaps: clean }, net: { status: 'converted', netRaw: '-20' } };
  const r = { ...robinhood, costs: { ...robinhood.costs, swaps: clean }, net: { status: 'converted', netRaw: '-4' } };
  const dataSpend = { vault: s.vault, nft: s.nft, serial: s.serial, asOf: asOf.consensusTimestamp,
    status: 'reconciled', positionCostMicroUsd: '2' };
  const net = (swaps, spend = dataSpend) => buildFundedDesk({ robinhood: { ...r, costs: { ...r.costs, swaps } },
    saucerswap: s, dataSpend: spend }).total.net;
  assert.equal(net(clean).afterTrackedCostsRaw, '-26');
  assert.equal(net(clean, { ...dataSpend, status: 'partial' }).afterTrackedCostsRaw, null);
  assert.equal(net(costs({ ...receipt, logs: [] })).afterTrackedCostsRaw, null);
  assert.equal(costs({ ...receipt, transactionHash: blockHash }).status, 'unverified');
  for (const entry of [null, { ...receipt.logs[0], transactionHash: 9 }]) {
    assert.equal(costs({ ...receipt, logs: [entry] }).status, 'unverified');
  }
  for (const signature of ['Swap(address,uint256,uint256,uint256,uint256,address)',
    'Swap(address,address,int256,int256,uint160,uint128,int24)', 'Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)']) {
    const swaps = costs({ ...receipt, logs: [{ address, topics: [id(signature)] }] });
    assert.equal(swaps.swapCount, 1);
    assert.equal(swaps.feeRaw, null);
    assert.equal(net(swaps).afterTrackedCostsRaw, null);
    assert.equal(net(swaps).afterGasRaw, '-24');
  }
});

test('only confirmed empty reads can label the whole desk empty', () => {
  const r = { ...robinhood, status: 'empty' }, s = { ...saucerswap, status: 'empty' };
  const build = overrides => buildFundedDesk({ robinhood: r, saucerswap: s, ...overrides });
  assert.equal(build({}).status, 'empty');
  assert.equal(build({ saucerswap: { ...s, asOf: null } }).status, 'partial');
  assert.equal(build({ demoPosition: { status: 'indexing' } }).status, 'partial');
  assert.equal(build({ robinhood: { ...r, source: 'cache' } }).status, 'cached');
  const ethereum = { source: 'rpc', status: 'live', asOf: { block: '100' }, network: { chainId: '11155111' }, valuation: { status: 'reconciled', valueRaw: '123' } };
  for (const override of [{ simulated: true }, { source: 'replay' }, { network: { chainId: '1' } }, { asOf: null }]) {
    const desk = build({ ethereum: { ...ethereum, ...override } });
    assert.equal(desk.status, 'partial');
    assert.equal(desk.venues[2].valuation, null);
  }
});
