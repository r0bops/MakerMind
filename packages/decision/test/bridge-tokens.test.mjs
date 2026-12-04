import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder, Interface, ZeroAddress, ZeroHash, getCreateAddress, toQuantity, zeroPadValue } from 'ethers';
import { prepareBridgeTokenDeployment, prepareBridgeTokenWiring } from '../bridge-tokens.mjs';
import { LAYERZERO_TESTNETS } from '../layerzero-bridge.mjs';

const account = (id) => `0x${BigInt(id).toString(16).padStart(40, '0')}`;
const owner = account(10);
const sender = account(11);
const htsAsset = account(500);
const bytecode = '0x6001';
const abi = AbiCoder.defaultAbiCoder();
const iface = new Interface([
  'function eid() view returns(uint32)', 'function owner() view returns(address)', 'function endpoint() view returns(address)',
  'function token() view returns(address)', 'function sharedDecimals() view returns(uint8)', 'function decimals() view returns(uint8)',
  'function decimalConversionRate() view returns(uint256)', 'function approvalRequired() view returns(bool)',
  'function peers(uint32) view returns(bytes32)', 'function enforcedOptions(uint32,uint16) view returns(bytes)',
  'function setPeer(uint32,bytes32)', 'function setEnforcedOptions((uint32 eid,uint16 msgType,bytes options)[])',
  'function isSupportedEid(uint32) view returns(bool)', 'function getSendLibrary(address,uint32) view returns(address)',
  'function getReceiveLibrary(address,uint32) view returns(address,bool)', 'function getConfig(address,address,uint32,uint32) view returns(bytes)',
]);
const chains = Object.fromEntries(Object.keys(LAYERZERO_TESTNETS).map((key, index) => [key, {
  owner, deployer: sender, adapter: account(200 + index), receiveGas: key === '40285' ? '350000' : '130000',
}]));
const readHts = async () => ({ token_id: '0.0.500', type: 'FUNGIBLE_COMMON', decimals: '6', deleted: false });
const receiveOptions = (remote) => '0x000301001101' + BigInt(chains[remote].receiveGas).toString(16).padStart(32, '0');

function reader(eid, { peersSet = false, wrongPeer = false, customConfig = false, wrongChain = false } = {}) {
  const network = LAYERZERO_TESTNETS[eid];
  const isHedera = eid === 40285;
  const { adapter } = chains[eid];
  const uln = abi.encode(['(uint64,uint8,uint8,uint8,address[],address[])'], [[1, 1, 0, 0, [account(45)], []]]);
  const executor = abi.encode(['(uint32,address)'], [[10_000, account(46)]]);
  return async (method, params) => {
    if (method === 'eth_chainId') return toQuantity(wrongChain ? 1 : network.chainId);
    if (method === 'eth_getBlockByNumber') return { number: '0x10' };
    if (method === 'eth_getTransactionCount') return '0x5';
    if (method === 'eth_getBalance') return isHedera ? toQuantity(10n ** 19n) : '0x0';
    if (method === 'eth_getCode') return bytecode;
    assert.equal(method, 'eth_call');
    const { name, args } = iface.parseTransaction(params[0]);
    const values = { eid: [eid], owner: [owner], endpoint: [network.endpoint], token: [isHedera ? htsAsset : adapter],
      sharedDecimals: [6], decimalConversionRate: [isHedera ? 1n : 10n ** 12n], approvalRequired: [isHedera],
      decimals: [isHedera ? 6 : 18], isSupportedEid: [true], getSendLibrary: [account(40)], getReceiveLibrary: [account(41), true] };
    if (name === 'peers') return iface.encodeFunctionResult(name,
      [wrongPeer ? zeroPadValue(owner, 32) : peersSet ? zeroPadValue(chains[args[0]].adapter, 32) : ZeroHash]);
    if (name === 'enforcedOptions') return iface.encodeFunctionResult(name, [peersSet ? receiveOptions(args[0]) : '0x']);
    if (name === 'getConfig') {
      const config = args[3] === 1n ? executor : uln;
      return iface.encodeFunctionResult(name, [customConfig && args[0] !== ZeroAddress ? '0x' : config]);
    }
    return iface.encodeFunctionResult(name, values[name]);
  };
}

test('constructs three unsigned token deployments with a single seed and Hedera relay value', async () => {
  const plan = await prepareBridgeTokenDeployment({ name: 'MakerMind Test USD', symbol: 'mmUSD',
    seedShared: '100000000', htsCreateHbar: '20', chains }, { htsBytecode: bytecode, evmBytecode: bytecode, rpcFor: reader });
  for (const [rawEid, item] of Object.entries(plan)) {
    const eid = Number(rawEid);
    const hts = eid === 40285;
    assert.equal(item.adapter, getCreateAddress({ from: sender, nonce: 5 }).toLowerCase());
    assert.equal(item.transaction.chainId, LAYERZERO_TESTNETS[eid].chainId);
    assert.equal(BigInt(item.transaction.value), hts ? 20n * 10n ** 18n : 0n);
    assert.equal(item.balanceExceedsValue, false);
    const fields = ['string', 'string', 'address', 'address'];
    if (!hts) fields.push('uint256');
    const args = abi.decode(fields, '0x' + item.transaction.data.slice(bytecode.length));
    assert.deepEqual(args.slice(0, 4).map((value, index) => index >= 2 ? value.toLowerCase() : value),
      ['MakerMind Test USD', 'mmUSD', LAYERZERO_TESTNETS[eid].endpoint, owner]);
    assert.equal(Array.from(args)[4], hts ? undefined : eid === 40161 ? 100n * 10n ** 18n : 0n);
  }
});

test('wires two peers on each adapter and verifies the repeat run without owner writes', async () => {
  const initial = await prepareBridgeTokenWiring({ chains }, { rpcFor: reader, readHts });
  assert.equal(initial[40285].htsTokenId, '0.0.500');
  for (const [eid, result] of Object.entries(initial)) {
    const remotes = Object.keys(chains).filter((other) => other !== eid);
    assert.equal(result.ready, false);
    assert.equal(result.transactions.length, 3);
    for (const [index, remote] of remotes.entries()) {
      const tx = result.transactions[index];
      assert.equal(tx.from, owner);
      assert.equal(tx.to, chains[eid].adapter);
      assert.deepEqual(Array.from(iface.decodeFunctionData('setPeer', tx.data)), [BigInt(remote), zeroPadValue(chains[remote].adapter, 32)]);
    }
    const [options] = iface.decodeFunctionData('setEnforcedOptions', result.transactions[2].data);
    assert.deepEqual(options.map(([remote, type, data]) => [remote.toString(), type, data]),
      remotes.map((remote) => [remote, 1n, receiveOptions(remote)]));
  }
  const wired = await prepareBridgeTokenWiring({ chains }, { rpcFor: (eid) => reader(eid, { peersSet: true }), readHts });
  assert.ok(Object.values(wired).every(({ ready, transactions }) => ready && transactions.length === 0));
});

test('refuses a substituted peer, custom verification policy or wrong network', async () => {
  await assert.rejects(prepareBridgeTokenWiring({ chains }, { rpcFor: (eid) => reader(eid, { wrongPeer: true }), readHts }), /trusts a different peer/);
  await assert.rejects(prepareBridgeTokenWiring({ chains }, { rpcFor: (eid) => reader(eid, { customConfig: true }), readHts }), /custom LayerZero policy/);
  await assert.rejects(prepareBridgeTokenWiring({ chains }, { rpcFor: (eid) => reader(eid, { wrongChain: true }), readHts }), /Unexpected network/);
});
