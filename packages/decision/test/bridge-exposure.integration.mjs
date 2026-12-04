import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Interface, toQuantity, zeroPadValue } from 'ethers';
import { Pool } from 'pg';
import { openBridgeActivityReader } from '../bridge-activity-reader.mjs';
import { claimExposureSigning, initializeBudget, prepareExposureStorage, readExposureBudget, reconcileBridgeExposure,
  reconcileExposure, recordExposureSubmission, reserveBridgeExposure, reserveExposure } from '../exposure-budget.mjs';
import { bridgePlanHash, buildBridgePlan, LAYERZERO_TESTNETS } from '../layerzero-bridge.mjs';

const SOURCE_EID = 40285;
const DESTINATION_EID = 40451;
const account = (id) => '0x' + id.toString(16).padStart(40, '0');
const hash = (id) => '0x' + id.toString(16).padStart(64, '0');
const source = { vault: account(10), oft: account(11) };
const destination = { vault: account(20), oft: account(21) };
const executor = account(30);
const sourceHash = hash(123);
const destinationHash = hash(456);
const guid = hash(789);
const iface = new Interface([
  'function eid() view returns (uint32)', 'function oft() view returns (address)', 'function endpoint() view returns (address)',
  'function peers(uint32) view returns (bytes32)',
  'function executor() view returns (address)',
  'function sharedDecimals() view returns (uint8)', 'function decimalConversionRate() view returns (uint256)',
  'function routes(uint32) view returns (address,bytes32)',
  'function execute(uint256,(uint32 destination,uint256 amount,uint256 minimum,uint256 maxNativeFee,uint256 deadline,bytes options))',
  'event TransferSent(uint256 indexed nonce,bytes32 indexed guid,uint32 indexed destination,address recipient,uint256 amountSent,uint256 amountReceived)',
  'event OFTSent(bytes32 indexed guid,uint32 dstEid,address indexed fromAddress,uint256 amountSentLD,uint256 amountReceivedLD)',
  'event OFTReceived(bytes32 indexed guid,uint32 srcEid,address indexed toAddress,uint256 amountReceivedLD)',
]);

const mandate = { vaults: { [SOURCE_EID]: source, [DESTINATION_EID]: destination } };
const args = { mandate, sourceEid: SOURCE_EID, destinationEid: DESTINATION_EID, nonce: '2', amount: '20', minimum: '19',
  maxNativeFee: '1000', deadline: 1796359000, options: '0x' };
const plan = buildBridgePlan(args);
const bridgeAmount = 20_000_000_000_000n;
const log = (address, name, values) => ({ address, ...iface.encodeEventLog(iface.getEvent(name), values) });

function reader(eid, { recipient = destination.vault, final = true, sourceRevert = false, sender = executor,
  peer = zeroPadValue(destination.oft, 32) } = {}) {
  const local = LAYERZERO_TESTNETS[eid];
  const outgoing = eid === SOURCE_EID;
  const block = { number: outgoing ? '0x101' : '0x74', hash: hash(outgoing ? 1 : 2), timestamp: outgoing ? '0x1000' : '0x101e' };
  return async (method, params) => {
    switch (method) {
      case 'eth_chainId': return '0x' + local.chainId.toString(16);
      case 'eth_getTransactionReceipt': return { status: outgoing && sourceRevert ? '0x0' : '0x1', blockNumber: block.number,
        blockHash: block.hash, logs: outgoing ? [log(source.vault, 'TransferSent', [2, guid, DESTINATION_EID, destination.vault, 20, 20]),
          log(source.oft, 'OFTSent', [guid, DESTINATION_EID, source.vault, 20, 20])] :
          [log(destination.oft, 'OFTReceived', [guid, SOURCE_EID, recipient, bridgeAmount])] };
      case 'eth_getTransactionByHash': return { blockHash: block.hash, to: source.vault, from: sender,
        value: toQuantity(256n * 10_000_000_000n),
        input: iface.encodeFunctionData('execute', [plan.nonce, plan.terms]) };
      case 'eth_getBlockByNumber': return params[0] === 'finalized' && !final ? { number: '0x1' } : block;
      case 'eth_call': {
        const { name } = iface.parseTransaction(params[0]);
        const values = { eid: [eid], oft: [outgoing ? source.oft : destination.oft],
          routes: [destination.vault, zeroPadValue(destination.oft, 32)], endpoint: [local.endpoint], executor: [executor], peers: [peer],
          sharedDecimals: [6], decimalConversionRate: [outgoing ? 1 : 10n ** 12n] };
        return iface.encodeFunctionResult(name, values[name]);
      }
      default: throw new Error('Unsupported test RPC method ' + method);
    }
  };
}

const connectionString = process.env.MAKERMIND_TEST_DATABASE_URL;
assert.ok(connectionString, 'Set MAKERMIND_TEST_DATABASE_URL to a disposable PostgreSQL database');

async function openBudget(pool, owner) {
  await prepareExposureStorage(pool);
  await initializeBudget(pool, { owner, capacity: '100000000', valuation: 'v1', validUntil: new Date(Date.now() + 60_000).toISOString(),
    observed: [{ id: 'lp', venue: 'saucerswap', kind: 'position', amount: '80000000' }] });
  assert.equal((await reserveBridgeExposure(pool, { owner, id: 'transfer', valuation: 'v1', amount: '15000000', plan })).accepted, true);
  assert.equal(await claimExposureSigning(pool, { owner, id: 'transfer', termsHash: bridgePlanHash(plan) }), true);
  await recordExposureSubmission(pool, { owner, id: 'transfer', transactionId: sourceHash });
}

test('in-transit assets consume headroom until the correct vault receives a finalized delivery', async () => {
  const pool = new Pool({ connectionString });
  const owner = randomUUID();
  try {
    assert.throws(() => buildBridgePlan({ ...args, destinationEid: 40161 }), /owner-approved vault/);
    await openBudget(pool, owner);
    const readActivity = openBridgeActivityReader(connectionString, owner);
    assert.deepEqual(await readActivity(null), []);
    const request = { owner, id: 'transfer', plan, sourceHash, sourceRpc: reader(SOURCE_EID) };
    await assert.rejects(reconcileBridgeExposure(pool, { ...request, sourceRpc: reader(SOURCE_EID, { peer: hash(99) }) }),
      /did not use the approved destination route/);
    assert.deepEqual(await readActivity(null), []);
    const progress = await reconcileBridgeExposure(pool, request);
    assert.deepEqual(progress, { state: 'in-transit', sourceHash, guid, sourceTimestamp: 4096 });
    await reconcileBridgeExposure(pool, request);
    const pending = await readActivity(null);
    assert.deepEqual(pending.map(({ status }) => status), ['IN_TRANSIT']);
    assert.deepEqual(pending[0].payload, { sourceEid: SOURCE_EID, destinationEid: DESTINATION_EID, sourceHash, guid,
      amount: '20', amountEid: SOURCE_EID });
    await assert.rejects(reconcileExposure(pool, { owner, id: 'transfer', transactionId: sourceHash,
      finalAmount: '0', evidence: 'source-only', sequence: '258' }), /verified destination settlement/);
    await assert.rejects(reconcileBridgeExposure(pool, { ...request, destinationHash,
      destinationRpc: reader(DESTINATION_EID, { recipient: account(42) }) }), /vault credit does not match/);
    await assert.rejects(reconcileBridgeExposure(pool, { ...request, destinationHash,
      destinationRpc: reader(DESTINATION_EID, { final: false }) }), /not finalized/);
    const position = { owner, id: 'next-lp', venue: 'uniswap', kind: 'position', amount: '10000000', valuation: 'v1', termsHash: 'a'.repeat(64) };
    assert.equal((await reserveExposure(pool, position)).reason, 'EXPOSURE_LIMIT');
    assert.equal((await readExposureBudget(pool, owner)).used, '95000000');
    assert.deepEqual(await readActivity(pending[0].sequence), []);
    const delivery = { ...request, destinationHash, destinationRpc: reader(DESTINATION_EID) };
    const settled = await reconcileBridgeExposure(pool, delivery);
    assert.equal(settled.amount, bridgeAmount.toString());
    assert.equal(settled.elapsedSeconds, 30);
    assert.deepEqual(await reconcileBridgeExposure(pool, delivery), settled);
    const terminal = await readActivity(pending[0].sequence);
    assert.deepEqual(terminal.map(({ status }) => status), ['DELIVERED']);
    assert.equal(terminal[0].payload.destinationHash, destinationHash);
    assert.equal(terminal[0].payload.amount, bridgeAmount.toString());
    assert.equal(terminal[0].observed_at.getTime() - pending[0].observed_at.getTime(), 30_000);
    assert.deepEqual(await readActivity(terminal[0].sequence), []);
    assert.deepEqual(await openBridgeActivityReader(connectionString, randomUUID())(null), []);
    assert.equal((await readExposureBudget(pool, owner)).used, '80000000');
    assert.equal((await reserveExposure(pool, position)).accepted, true);
  } finally {
    await pool.end();
  }
});

test('a finalized source revert releases its reservation without a fictitious delivery', async () => {
  const pool = new Pool({ connectionString });
  const owner = randomUUID();
  try {
    await openBudget(pool, owner);
    await assert.rejects(reconcileBridgeExposure(pool, { owner, id: 'transfer', plan, sourceHash,
      sourceRpc: reader(SOURCE_EID, { sourceRevert: true, sender: account(31) }) }), /does not match the approved bridge terms/);
    assert.equal((await readExposureBudget(pool, owner)).used, '95000000');
    const result = await reconcileBridgeExposure(pool, { owner, id: 'transfer', plan, sourceHash,
      sourceRpc: reader(SOURCE_EID, { sourceRevert: true }) });
    assert.equal(result.state, 'reverted');
    const activity = await openBridgeActivityReader(connectionString, owner)(null);
    assert.deepEqual(activity.map(({ status }) => status), ['REVERTED']);
    assert.equal((await readExposureBudget(pool, owner)).used, '80000000');
  } finally {
    await pool.end();
  }
});
