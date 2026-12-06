import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder, Interface, ZeroHash, getCreateAddress, toQuantity, zeroPadValue } from 'ethers';
import { buildBridgePlan, findBridgeDestination, layerZeroRpc, LAYERZERO_TESTNETS, prepareBridgeAction, prepareBridgeVaultDeployment } from '../layerzero-bridge.mjs';

const abi = AbiCoder.defaultAbiCoder();
const account = (id) => '0x' + BigInt(id).toString(16).padStart(40, '0');
const owner = account(101);
const executor = account(102);
const sourceEid = 40285;
const destinationEid = 40451;
const contracts = Object.fromEntries(Object.keys(LAYERZERO_TESTNETS).map((eid, index) => [eid,
  { owner, deployer: account(index + 105), oft: account(index + 205), nonce: String(index) }]));
const deployment = prepareBridgeVaultDeployment(contracts, '0x60');
const args = { mandate: { vaults: deployment }, sourceEid, destinationEid, nonce: '2', amount: '20', minimum: '19',
  maxNativeFee: '1000', deadline: 5000, options: '0x' };
const terms = '(uint32 destination,uint256 amount,uint256 minimum,uint256 maxNativeFee,uint256 deadline,bytes options)';
const iface = new Interface([
  'function eid() view returns (uint32)', 'function oft() view returns (address)', 'function endpoint() view returns (address)',
  'function sharedDecimals() view returns (uint8)', 'function decimalConversionRate() view returns (uint256)',
  'function token() view returns (address)', 'function asset() view returns (address)', 'function approvalRequired() view returns (bool)',
  'function routes(uint32) view returns (address,bytes32)', 'function peers(uint32) view returns (bytes32)',
  'function owner() view returns (address)', 'function executor() view returns (address)', 'function nonce() view returns (uint256)',
  'function approval() view returns (bytes32)', `function quote(${terms}) view returns (uint256)`,
  'function balanceOf(address) view returns (uint256)', `function approveTransfer(uint256,${terms})`, `function execute(uint256,${terms})`,
]);

function reader(eid, { nonce = 1, approval = ZeroHash, peer, fee = 4, timestamp = 1000 } = {}) {
  return async (method, params) => {
    const network = LAYERZERO_TESTNETS[eid];
    if (method === 'eth_chainId') return toQuantity(network.chainId);
    if (method === 'eth_getBlockByNumber') return { number: '0x10', timestamp: toQuantity(timestamp) };
    assert.equal(method, 'eth_call');
    assert.equal(params[1], '0x10');
    const { name, args } = iface.parseTransaction(params[0]);
    const local = deployment[eid];
    const asset = eid === 40285 ? account(300) : local.oft;
    const values = { eid: [eid], oft: [local.oft], endpoint: [network.endpoint], token: [asset], asset: [asset],
      approvalRequired: [eid === 40285], sharedDecimals: [6], decimalConversionRate: [eid === 40285 ? 1n : 10n ** 12n],
      owner: [owner], executor: [executor], nonce: [nonce], approval: [approval], quote: [fee], balanceOf: [20n * 10n ** 12n] };
    if (name === 'peers') return iface.encodeFunctionResult(name, [peer ?? zeroPadValue(deployment[args[0]].oft, 32)]);
    if (name === 'routes') {
      const remote = deployment[args[0]];
      return iface.encodeFunctionResult(name, [remote.vault, zeroPadValue(remote.oft, 32)]);
    }
    return iface.encodeFunctionResult(name, values[name]);
  };
}

test('all six immutable vault routes point at the predicted CREATE addresses and matching OFTs', () => {
  assert.equal(Object.keys(deployment).length, 3);
  for (const [eid, result] of Object.entries(deployment)) {
    const { deployer, nonce } = contracts[eid];
    assert.equal(result.vault, getCreateAddress({ from: deployer, nonce }).toLowerCase());
    const [decodedOwner, adapter, eids, routes] = abi.decode(['address', 'address', 'uint32[]', '(address,bytes32)[]'],
      '0x' + result.transaction.data.slice(4));
    assert.equal(decodedOwner.toLowerCase(), owner);
    assert.equal(adapter.toLowerCase(), result.oft);
    assert.equal(eids.length, 2);
    eids.forEach((remote, index) => assert.deepEqual([routes[index][0].toLowerCase(), routes[index][1]],
      [deployment[remote].vault, zeroPadValue(deployment[remote].oft, 32)]));
  }
});

test('constructs separate approval and execution transactions using the pinned nonce and native fee units', async () => {
  const plan = buildBridgePlan(args);
  const destinationRpc = reader(destinationEid);
  const approved = await prepareBridgeAction({ plan, sourceRpc: reader(sourceEid), destinationRpc, stage: 'approve' });
  assert.equal(approved.transaction.from, owner);
  assert.equal(approved.transaction.value, '0x0');
  assert.equal(approved.destinationAmount, '20000000000000');
  assert.equal(approved.transaction.data, iface.encodeFunctionData('approveTransfer', [plan.nonce, plan.terms]));
  const request = { plan, destinationRpc, stage: 'execute' };
  await assert.rejects(prepareBridgeAction({ ...request, sourceRpc: reader(sourceEid, { nonce: 2 }) }), /approval is missing/);
  const executed = await prepareBridgeAction({ ...request, sourceRpc: reader(sourceEid, { nonce: 2, approval: approved.approval }) });
  assert.equal(executed.transaction.from, executor);
  assert.equal(BigInt(executed.transaction.value), 40_000_000_000n);
  assert.equal(executed.transaction.data, iface.encodeFunctionData('execute', [plan.nonce, plan.terms]));
});

test('rejects changed peers, excessive fees, expired terms and amounts that lose precision on return', async () => {
  const plan = buildBridgePlan(args);
  const request = { plan, sourceRpc: reader(sourceEid), destinationRpc: reader(destinationEid), stage: 'approve' };
  await assert.rejects(prepareBridgeAction({ ...request, destinationRpc: reader(destinationEid, { peer: ZeroHash }) }), /OFT peer differs/);
  await assert.rejects(prepareBridgeAction({ ...request, sourceRpc: reader(sourceEid, { fee: 1001 }) }), /fee within the mandate/);
  await assert.rejects(prepareBridgeAction({ ...request, sourceRpc: reader(sourceEid, { timestamp: 5001 }) }), /expired/);
  const dusty = buildBridgePlan({ ...args, sourceEid: destinationEid, destinationEid: sourceEid, amount: '20000000000001' });
  await assert.rejects(prepareBridgeAction({ ...request, plan: dusty, sourceRpc: reader(destinationEid), destinationRpc: reader(sourceEid) }), /OFT dust/);
});

const sourceHash = `0x${'a1'.repeat(32)}`;
const guid = `0x${'b2'.repeat(32)}`;
const destinationHash = `0x${'c3'.repeat(32)}`;
const scanRequest = { sourceEid, destinationEid, sourceHash, guid };
const indexedMessage = { guid, pathway: { srcEid: sourceEid, dstEid: destinationEid },
  source: { tx: { txHash: sourceHash } }, destination: { tx: { txHash: destinationHash } }, status: { name: 'DELIVERED' } };
const scanMessages = (data) => async () => Response.json({ data });

test('discovers a destination candidate only for the same GUID, source transaction and direction', async () => {
  const unrelated = [
    { ...indexedMessage, guid: ZeroHash },
    { ...indexedMessage, pathway: { ...indexedMessage.pathway, srcEid: 40161 } },
    { ...indexedMessage, pathway: { ...indexedMessage.pathway, dstEid: 40161 } },
    { ...indexedMessage, source: { tx: { txHash: ZeroHash } } },
  ];
  assert.deepEqual(await findBridgeDestination(scanRequest, scanMessages(unrelated)),
    { scanStatus: 'NOT_INDEXED', destinationHash: null });

  const result = await findBridgeDestination(scanRequest, async (url, options) => {
    assert.equal(url, `https://scan-testnet.layerzero-api.com/v1/messages/tx/${sourceHash}`);
    assert.equal(options.redirect, 'error');
    const destination = { tx: { txHash: `0x${destinationHash.slice(2).toUpperCase()}` } };
    return Response.json({ data: [...unrelated, { ...indexedMessage, destination }] });
  });
  assert.deepEqual(result, { scanStatus: 'DELIVERED', destinationHash });
});

test('distinguishes indexing and delivery waits from scan errors or ambiguous evidence', async () => {
  const missing = async () => Response.json({ code: 4040 }, { status: 404 });
  assert.deepEqual(await findBridgeDestination(scanRequest, missing), { scanStatus: 'NOT_INDEXED', destinationHash: null });
  for (const name of ['INFLIGHT', 'FAILED']) {
    const messages = [{ ...indexedMessage, status: { name } }];
    assert.deepEqual(await findBridgeDestination(scanRequest, scanMessages(messages)), { scanStatus: name, destinationHash: null });
  }
  const outage = async () => Response.json({ error: 'unavailable' }, { status: 503 });
  await assert.rejects(findBridgeDestination(scanRequest, outage), /HTTP 503/);
  await assert.rejects(findBridgeDestination(scanRequest, scanMessages(null)), /invalid message list/);
  await assert.rejects(findBridgeDestination(scanRequest, scanMessages([indexedMessage, indexedMessage])), /ambiguous/);
  await assert.rejects(findBridgeDestination(scanRequest, scanMessages([{ ...indexedMessage, destination: null }])), /without a valid destination/);
});

test('bridge RPC retries throttled reads within a bound and sends signed bytes only once', async () => {
  const waits = [];
  let calls = 0;
  const rpc = layerZeroRpc(sourceEid, {
    wait: ms => waits.push(ms),
    request: async () => ++calls === 2 ? Response.json({ result: '0x128' })
      : new Response(null, { status: 429, headers: { 'retry-after': '3' } }),
  });
  assert.equal(await rpc('eth_chainId', []), '0x128');
  assert.deepEqual(waits, [3000]);
  await assert.rejects(rpc('eth_sendRawTransaction', ['0x']), /HTTP 429/);
  assert.equal(calls, 3);
  await assert.rejects(rpc('eth_call', []), /HTTP 429/);
  assert.equal(calls, 7);
  assert.deepEqual(waits, [3000, 3000, 3000, 4000]);
  const unavailable = layerZeroRpc(sourceEid, { wait: () => assert.fail('unexpected retry'),
    request: async () => new Response(null, { status: 429, headers: { 'retry-after': '120' } }) });
  await assert.rejects(unavailable('eth_call', []), /HTTP 429/);
});
