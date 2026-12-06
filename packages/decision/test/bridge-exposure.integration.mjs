import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AbiCoder, Interface, Transaction, Wallet, keccak256, toQuantity, zeroPadValue } from 'ethers';
import { Pool } from 'pg';
import { openBridgeActivityReader, openVenueShiftActivityReader } from '../bridge-activity-reader.mjs';
import { submitBridgeTransfer } from '../bridge-executor.mjs';
import { claimExposureSigning, initializeBudget, prepareExposureStorage, readExposureBudget, reconcileBridgeExposure,
  readBridgeSubmission, readVenueShiftSettlement, reconcileExposure, reconcileVenueShiftExposure, recordVenueShiftAudit, recordExposureSubmission, renewExposureValuation, reserveBridgeExposure,
  reserveExposure } from '../exposure-budget.mjs';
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
const terms = '(uint32 destination,uint256 amount,uint256 minimum,uint256 maxNativeFee,uint256 deadline,bytes options)';
const iface = new Interface([
  'function eid() view returns (uint32)', 'function oft() view returns (address)', 'function endpoint() view returns (address)',
  'function peers(uint32) view returns (bytes32)',
  'function executor() view returns (address)',
  'function sharedDecimals() view returns (uint8)', 'function decimalConversionRate() view returns (uint256)',
  'function routes(uint32) view returns (address,bytes32)',
  'function owner() view returns (address)', 'function nonce() view returns (uint256)', 'function approval() view returns (bytes32)',
  'function asset() view returns (address)', 'function token() view returns (address)', 'function approvalRequired() view returns (bool)',
  'function balanceOf(address) view returns (uint256)', `function quote(${terms}) view returns(uint256)`, `function execute(uint256,${terms})`,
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
  receiptHash, transactionHash, executorAddress = executor, ownerAddress = account(32), approval = hash(0), peer } = {}) {
  const local = LAYERZERO_TESTNETS[eid];
  const outgoing = eid === SOURCE_EID;
  const block = { number: outgoing ? '0x101' : '0x74', hash: hash(outgoing ? 1 : 2), timestamp: outgoing ? '0x1000' : '0x101e' };
  return async (method, params) => {
    switch (method) {
      case 'eth_chainId': return '0x' + local.chainId.toString(16);
      case 'eth_getTransactionReceipt': return { transactionHash: receiptHash ?? params[0], status: outgoing && sourceRevert ? '0x0' : '0x1', blockNumber: block.number,
        blockHash: block.hash, logs: outgoing ? [log(source.vault, 'TransferSent', [2, guid, DESTINATION_EID, destination.vault, 20, 20]),
          log(source.oft, 'OFTSent', [guid, DESTINATION_EID, source.vault, 20, 20])] :
          [log(destination.oft, 'OFTReceived', [guid, SOURCE_EID, recipient, bridgeAmount])] };
      case 'eth_getTransactionByHash': return { hash: transactionHash ?? params[0], blockHash: block.hash, to: source.vault, from: sender,
        value: toQuantity(256n * 10_000_000_000n),
        input: iface.encodeFunctionData('execute', [plan.nonce, plan.terms]) };
      case 'eth_getBlockByNumber': return params[0] === 'finalized' && !final ? { number: '0x1' } : block;
      case 'eth_call': {
        const { name } = iface.parseTransaction(params[0]);
        const remote = outgoing ? destination : source;
        const token = outgoing ? account(33) : destination.oft;
        const values = { eid: [eid], oft: [outgoing ? source.oft : destination.oft],
          routes: [remote.vault, zeroPadValue(remote.oft, 32)], endpoint: [local.endpoint], executor: [executorAddress],
          peers: [peer ?? zeroPadValue(remote.oft, 32)], sharedDecimals: [6], decimalConversionRate: [outgoing ? 1 : 10n ** 12n],
          owner: [ownerAddress], approval: [approval], nonce: [2], quote: [256n], asset: [token], token: [token],
          balanceOf: [25n], approvalRequired: [outgoing] };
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
    await assert.rejects(reconcileBridgeExposure(pool, { ...request, sourceRpc: reader(SOURCE_EID, { receiptHash: hash(98) }) }),
      /receipt identifies a different transaction/);
    await assert.rejects(reconcileBridgeExposure(pool, { ...request, sourceRpc: reader(SOURCE_EID, { transactionHash: hash(98) }) }),
      /does not match the approved bridge terms/);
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
    await assert.rejects(reconcileBridgeExposure(pool, { ...request, destinationHash,
      destinationRpc: reader(DESTINATION_EID, { receiptHash: hash(97) }) }), /receipt identifies a different transaction/);
    const position = { owner, id: 'next-lp', venue: 'uniswap', kind: 'position', amount: '10000000', valuation: 'v1', termsHash: 'a'.repeat(64) };
    assert.equal((await reserveExposure(pool, position)).reason, 'EXPOSURE_LIMIT');
    assert.equal((await readExposureBudget(pool, owner)).used, '95000000');
    assert.deepEqual(await readActivity(pending[0].sequence), []);
    const delivery = { ...request, destinationHash, destinationRpc: reader(DESTINATION_EID) };
    const progressFromScan = await reconcileBridgeExposure(pool, { ...request, discoverDestination: async () =>
      ({ scanStatus: 'NOT_INDEXED', destinationHash: null }) });
    assert.equal(progressFromScan.state, 'in-transit');
    assert.equal(progressFromScan.scanStatus, 'NOT_INDEXED');
    await assert.rejects(reconcileBridgeExposure(pool, { ...request, discoverDestination: async () => {
      throw new Error('index unavailable');
    } }), /index unavailable/);
    const candidate = async evidence => {
      assert.deepEqual(evidence, { sourceEid: SOURCE_EID, destinationEid: DESTINATION_EID, sourceHash, guid });
      return { scanStatus: 'DELIVERED', destinationHash };
    };
    await assert.rejects(reconcileBridgeExposure(pool, { ...request, discoverDestination: candidate,
      destinationRpc: reader(DESTINATION_EID, { final: false }) }), /not finalized/);
    assert.equal((await readExposureBudget(pool, owner)).used, '95000000');
    const settled = await reconcileBridgeExposure(pool, { ...request, discoverDestination: candidate, destinationRpc: delivery.destinationRpc });
    const resumed = await reconcileBridgeExposure(pool, { ...request, destinationRpc: delivery.destinationRpc,
      discoverDestination: async () => assert.fail('saved destination should be used') });
    assert.deepEqual(resumed, settled);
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

test('a restarted executor recovers its journaled transaction and releases headroom only after delivery', async () => {
  const pool = new Pool({ connectionString });
  const restarted = new Pool({ connectionString });
  const owner = Wallet.createRandom().address.toLowerCase();
  const signer = Wallet.createRandom();
  const authorized = signer.address.toLowerCase();
  const job = { owner, id: 'restart-transfer', valuation: 'v1', amount: '15000000', plan };
  const approval = keccak256(AbiCoder.defaultAbiCoder().encode(['uint256', 'address', 'uint256', terms],
    [296, source.vault, plan.nonce, plan.terms]));
  const base = reader(SOURCE_EID, { ownerAddress: owner, approval, sender: authorized, executorAddress: authorized });
  const destinationRpc = reader(DESTINATION_EID);
  let signed;
  let visible = false;
  let signatures = 0;
  let broadcasts = 0;
  const wallet = { address: authorized, signTransaction: async (tx) => { signatures++; return signer.signTransaction(tx); } };
  const sourceRpc = async (method, params) => {
    if (method === 'eth_getTransactionCount') return '0x7';
    if (method === 'eth_estimateGas') return '0x1e8480';
    if (method === 'eth_gasPrice') return '0x5';
    if (method === 'eth_getTransactionByHash') return visible ? { ...(await base(method, params)), hash: signed.hash } : null;
    if (method === 'eth_sendRawTransaction') {
      broadcasts++;
      signed = Transaction.from(params[0]);
      assert.equal(signed.from.toLowerCase(), authorized);
      assert.equal(signed.to, source.vault);
      assert.equal(signed.chainId, 296n);
      assert.equal(signed.nonce, 7);
      const entry = await readBridgeSubmission(restarted, job);
      assert.equal(entry.sourceHash, signed.hash);
      assert.equal(entry.signedTransaction, params[0]);
      throw new Error('Accepted by the mock endpoint, then disconnected before sending its response');
    }
    return base(method, params);
  };
  try {
    await prepareExposureStorage(pool);
    await initializeBudget(pool, { owner, capacity: '100000000', valuation: 'v1', validUntil: new Date(Date.now() + 60_000).toISOString(),
      observed: [{ id: 'lp', venue: 'saucerswap', kind: 'position', amount: '80000000' }] });
    const options = { job, sourceRpc, destinationRpc };
    await assert.rejects(submitBridgeTransfer(pool, options), /wallet is required/);
    assert.equal((await readExposureBudget(pool, owner)).used, '80000000');
    await assert.rejects(submitBridgeTransfer(pool, { ...options, loadWallet: () => wallet }), /is journaled/);
    assert.equal((await readExposureBudget(restarted, owner)).used, '95000000');
    const competing = { owner, id: 'next-lp', venue: 'uniswap', kind: 'position', amount: '10000000', valuation: 'v1', termsHash: 'a'.repeat(64) };
    assert.equal((await reserveExposure(restarted, competing)).reason, 'EXPOSURE_LIMIT');
    const sameNonce = await submitBridgeTransfer(restarted, { ...options, wallet, job: { ...job, id: 'another-bridge', amount: '1000000' } });
    assert.equal(sameNonce.state, 'EXECUTOR_NONCE_RESERVED');
    assert.equal((await readExposureBudget(restarted, owner)).used, '95000000');
    visible = true;
    assert.equal((await submitBridgeTransfer(restarted, options)).sourceHash, signed.hash);
    assert.deepEqual([signatures, broadcasts], [1, 1]);
    const evidence = { owner, id: job.id, plan, sourceHash: signed.hash, sourceRpc, destinationRpc };
    assert.equal((await reconcileBridgeExposure(restarted, evidence)).state, 'in-transit');
    assert.equal((await reserveExposure(restarted, competing)).reason, 'EXPOSURE_LIMIT');
    assert.equal((await reconcileBridgeExposure(restarted, { ...evidence, destinationHash })).state, 'delivered');
    assert.equal((await reserveExposure(restarted, competing)).accepted, true);
  } finally {
    await Promise.all([pool.end(), restarted.end()]);
  }
});

test('a verified venue shift is recorded once for its owner with both receipt hashes', async () => {
  const pool = new Pool({ connectionString });
  const owner = randomUUID();
  const venue = 'robinhood-testnet:uniswap-v4';
  const id = `${venue}:shift:${sourceHash}`;
  const termsHash = 'c'.repeat(64);
  const result = { owner, id, transactionId: destinationHash, finalAmount: '74001', evidence: 'verified shift', sequence: '42',
    expectedTermsHash: termsHash };
  const event = { sourceTx: sourceHash, tokenId: '19877' };
  const read = openVenueShiftActivityReader(connectionString, owner);
  try {
    await prepareExposureStorage(pool);
    await initializeBudget(pool, { owner, capacity: '1000000', valuation: 'v1', validUntil: new Date(Date.now() + 60_000).toISOString(), observed: [] });
    assert.equal((await reserveExposure(pool, { owner, id, venue, kind: 'position', valuation: 'v1', amount: '74001', termsHash })).accepted, true);
    assert.equal(await claimExposureSigning(pool, { owner, id, termsHash }), true);
    await recordExposureSubmission(pool, { owner, id, transactionId: destinationHash });
    await assert.rejects(reconcileVenueShiftExposure(pool, { ...result, expectedTermsHash: 'd'.repeat(64) }, event), /reserved terms/);
    assert.deepEqual(await read(null), []);
    await reconcileVenueShiftExposure(pool, result, event);
    await reconcileVenueShiftExposure(pool, result, event);
    const rows = await read(null);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].payload, { ...event, destinationTx: destinationHash, exposure: '74001' });
    assert.deepEqual(await read(rows[0].sequence), []);
    const publication = { verified: true, topic: '0.0.11720113', sequence: '12', sourceTx: sourceHash,
      destinationTx: destinationHash, evidenceHash: result.evidence };
    await assert.rejects(recordVenueShiftAudit(pool, { owner, id }, { ...publication, destinationTx: hash(999) }), /differs/);
    await recordVenueShiftAudit(pool, { owner, id }, publication);
    await recordVenueShiftAudit(pool, { owner, id }, publication);
    const stored = await readVenueShiftSettlement(pool, { owner, id });
    assert.deepEqual(stored.hcsPublication, { topic: publication.topic, sequence: publication.sequence });
    await assert.rejects(recordVenueShiftAudit(pool, { owner, id }, { ...publication, sequence: '13' }), /already recorded/);

    assert.deepEqual(await openVenueShiftActivityReader(connectionString, randomUUID())(null), []);
    assert.deepEqual((await readExposureBudget(pool, owner)).exposures, [{ kind: 'position', state: 'live', amount: '74001' }]);
    await renewExposureValuation(pool, { owner, previousValuation: 'v1', valuation: 'v2',
      validUntil: new Date(Date.now() + 60_000).toISOString(), observed: [{ id, amount: '95000', sequence: '50', evidence: 'new mark' }] });
    assert.deepEqual((await readExposureBudget(pool, owner)).exposures, [{ kind: 'position', state: 'live', amount: '95000' }]);
    assert.deepEqual(await readVenueShiftSettlement(pool, { owner, id }), stored);
    assert.equal(await readVenueShiftSettlement(pool, { owner: randomUUID(), id }), null);
  } finally {
    await pool.end();
  }
});
