import { Interface, ZeroAddress, ZeroHash, concat, getAddress, getCreateAddress, isHexString, solidityPacked,
  toQuantity, zeroPadValue } from 'ethers';
import { inspectLayerZeroDefaults, LAYERZERO_TESTNETS, layerZeroRpc } from './layerzero-bridge.mjs';
import { tokenUnits } from './price-mark.mjs';

const HEDERA = 40285;
const SEPOLIA = 40161;
const EIDS = Object.keys(LAYERZERO_TESTNETS).map(Number);
const SHARED_DECIMALS = 6;
const MAX_HTS_SUPPLY = 2n ** 63n - 1n;
const HBAR_TO_RELAY_UNITS = 10n ** 18n;
const htsConstructor = new Interface(['constructor(string name,string symbol,address endpoint,address owner)']);
const oftConstructor = new Interface(['constructor(string name,string symbol,address endpoint,address owner,uint256 premint)']);

const tokenAbi = new Interface([
  'function owner() view returns (address)', 'function endpoint() view returns (address)', 'function token() view returns (address)',
  'function sharedDecimals() view returns (uint8)', 'function decimalConversionRate() view returns (uint256)',
  'function approvalRequired() view returns (bool)', 'function peers(uint32) view returns (bytes32)',
  'function enforcedOptions(uint32,uint16) view returns (bytes)', 'function setPeer(uint32,bytes32)',
  'function setEnforcedOptions((uint32 eid,uint16 msgType,bytes options)[])',
]);
const erc20 = new Interface(['function decimals() view returns (uint8)']);
const endpointAbi = new Interface([
  'function eid() view returns (uint32)', 'function getSendLibrary(address,uint32) view returns (address)',
  'function getReceiveLibrary(address,uint32) view returns (address,bool)',
  'function getConfig(address,address,uint32,uint32) view returns (bytes)',
]);
const assert = (condition, message) => { if (!condition) throw new Error(message); };

function address(value) {
  const normalized = getAddress(value).toLowerCase();
  assert(normalized !== ZeroAddress, 'Bridge token addresses must be nonzero');
  return normalized;
}

function networkMap(chains) {
  assert(Object.keys(chains).length === EIDS.length && EIDS.every((eid) => chains[eid]), 'Provide exactly the three MakerMind testnets');
  return EIDS;
}

async function query(rpc, to, abi, method, params = [], block = 'latest') {
  const result = await rpc('eth_call', [{ to, data: abi.encodeFunctionData(method, params) }, block]);
  return abi.decodeFunctionResult(method, result)[0];
}

async function checkedHeight(rpc, network, eid) {
  const [chain, head] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])]);
  assert(Number(chain) === network.chainId && head?.number, `Unexpected network on EID ${eid}`);
  const endpointEid = await query(rpc, network.endpoint, endpointAbi, 'eid', [], head.number);
  assert(Number(endpointEid) === eid, `Endpoint reports the wrong EID for ${eid}`);
  return head.number;
}

export async function prepareBridgeTokenDeployment({ name, symbol, seedShared, htsCreateHbar, chains },
  { htsBytecode, evmBytecode, rpcFor = layerZeroRpc }) {
  assert(typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 50 &&
    /^[A-Za-z][A-Za-z0-9]{0,11}$/.test(symbol), 'Provide a bounded mock token name and symbol');
  assert([htsBytecode, evmBytecode].every((value) => isHexString(value, true) && value !== '0x'), 'Build both pinned OFT artifacts first');
  const supply = tokenUnits(seedShared, 'initial supply at six shared decimals');
  const htsValue = tokenUnits(htsCreateHbar, 'HTS constructor value in whole HBAR');
  assert(supply > 0n && supply <= MAX_HTS_SUPPLY && htsValue > 0n, 'Initial supply or HTS constructor value is out of range');
  const eids = networkMap(chains);
  return Object.fromEntries(await Promise.all(eids.map(async (eid) => {
    const rpc = rpcFor(eid);
    const network = LAYERZERO_TESTNETS[eid];
    const block = await checkedHeight(rpc, network, eid);
    const { owner, deployer } = chains[eid];
    const from = address(deployer);
    const tokenOwner = address(owner);
    const [pendingNonce, balance] = await Promise.all([
      rpc('eth_getTransactionCount', [from, 'pending']), rpc('eth_getBalance', [from, block]),
    ]);
    const nativeValue = eid === HEDERA ? htsValue * HBAR_TO_RELAY_UNITS : 0n;
    const premint = eid === SEPOLIA ? supply * 10n ** 12n : 0n;
    const args = [name, symbol, network.endpoint, tokenOwner];
    const data = eid === HEDERA ? concat([htsBytecode, htsConstructor.encodeDeploy(args)]) :
      concat([evmBytecode, oftConstructor.encodeDeploy([...args, premint])]);
    const nonce = BigInt(pendingNonce);
    return [eid, { owner: tokenOwner, adapter: address(getCreateAddress({ from, nonce })), initialLocalSupply: premint.toString(),
      localDecimals: eid === HEDERA ? SHARED_DECIMALS : 18, sharedDecimals: SHARED_DECIMALS, balance,
      balanceExceedsValue: BigInt(balance) > nativeValue,
      transaction: { chainId: network.chainId, from, nonce: toQuantity(nonce), data, value: toQuantity(nativeValue) } }];
  })));
}

function receiveOptions(gas) {
  const units = tokenUnits(gas, 'executor receive gas');
  assert(units >= 50_000n && units <= 2n ** 128n - 1n, 'Invalid executor receive gas');
  return solidityPacked(['uint16', 'uint8', 'uint16', 'uint8', 'uint128'], [3, 1, 17, 1, units]);
}

async function readHtsAsset(asset) {
  const number = BigInt(asset);
  assert(number > 0n && number <= MAX_HTS_SUPPLY, 'Expected a long-zero HTS token address');
  const tokenId = `0.0.${number}`;
  const response = await fetch(`https://testnet.mirrornode.hedera.com/api/v1/tokens/${tokenId}`,
    { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  assert(response.ok, `Hedera HTS token lookup: HTTP ${response.status}`);
  return response.json();
}

async function checkDefaultRoute(rpc, adapter, eid, remote, block) {
  const defaults = await inspectLayerZeroDefaults(rpc, eid, remote);
  const read = (method, args) => query(rpc, defaults.endpoint, endpointAbi, method, args, block);
  const [send, receive] = await Promise.all([
    read('getSendLibrary', [adapter, remote]), read('getReceiveLibrary', [adapter, remote]),
  ]);
  assert(defaults.isDefault && address(send) === defaults.send && address(receive) === defaults.receive,
    `OFT does not use the default LayerZero libraries on ${eid} → ${remote}`);
  const policies = await Promise.all([[defaults.send, 1], [defaults.send, 2], [defaults.receive, 2]].map(async ([library, type]) =>
    Promise.all([read('getConfig', [adapter, library, remote, type]), read('getConfig', [ZeroAddress, library, remote, type])])));
  assert(policies.every(([actual, expected]) => actual === expected), `OFT uses a custom LayerZero policy on ${eid} → ${remote}`);
}

export async function prepareBridgeTokenWiring({ chains }, { rpcFor = layerZeroRpc, readHts = readHtsAsset } = {}) {
  const eids = networkMap(chains);
  const routes = Object.fromEntries(eids.map((eid) => [eid, {
    owner: address(chains[eid].owner), adapter: address(chains[eid].adapter), receive: receiveOptions(chains[eid].receiveGas),
  }]));
  return Object.fromEntries(await Promise.all(eids.map(async (eid) => {
    const rpc = rpcFor(eid);
    const network = LAYERZERO_TESTNETS[eid];
    const block = await checkedHeight(rpc, network, eid);
    const { adapter, owner } = routes[eid];
    const read = (method, params) => query(rpc, adapter, tokenAbi, method, params, block);
    const [actualOwner, endpoint, rawAsset, shared, rate, requiresApproval] = await Promise.all([
      read('owner'), read('endpoint'), read('token'), read('sharedDecimals'), read('decimalConversionRate'), read('approvalRequired'),
    ]);
    const asset = address(rawAsset);
    const localDecimals = eid === HEDERA ? SHARED_DECIMALS : 18;
    const decimals = await query(rpc, asset, erc20, 'decimals', [], block);
    assert(address(actualOwner) === owner && address(endpoint) === network.endpoint && Number(shared) === SHARED_DECIMALS &&
      Number(decimals) === localDecimals && rate === 10n ** BigInt(localDecimals - SHARED_DECIMALS) &&
      requiresApproval === (eid === HEDERA) && (asset !== adapter) === (eid === HEDERA), `Wrong OFT deployment on EID ${eid}`);
    let htsTokenId = null;
    if (eid === HEDERA) {
      const token = await readHts(asset);
      htsTokenId = `0.0.${BigInt(asset)}`;
      assert(token?.token_id === htsTokenId && token.type === 'FUNGIBLE_COMMON' && Number(token.decimals) === localDecimals &&
        token.deleted === false, 'Hedera OFT does not use the expected six-decimal HTS asset');
    }
    const peers = await Promise.all(eids.filter((remote) => remote !== eid).map(async (remote) => {
      const [existingPeer, existingOptions] = await Promise.all([
        read('peers', [remote]), read('enforcedOptions', [remote, 1]), checkDefaultRoute(rpc, adapter, eid, remote, block),
      ]);
      const expectedPeer = zeroPadValue(routes[remote].adapter, 32);
      const expectedOptions = routes[remote].receive;
      assert(existingPeer === ZeroHash || existingPeer === expectedPeer, `EID ${eid} already trusts a different peer on EID ${remote}`);
      assert(existingOptions === '0x' || existingOptions === expectedOptions, `EID ${eid} already enforces different options on EID ${remote}`);
      return { remote, expectedPeer, expectedOptions, setPeer: existingPeer === ZeroHash, setOptions: existingOptions === '0x' };
    }));
    const tx = (method, params) => ({ chainId: network.chainId, from: owner, to: adapter, data: tokenAbi.encodeFunctionData(method, params), value: '0x0' });
    const transactions = peers.filter(({ setPeer }) => setPeer)
      .map(({ remote, expectedPeer }) => tx('setPeer', [remote, expectedPeer]));
    const options = peers.filter(({ setOptions }) => setOptions)
      .map(({ remote, expectedOptions }) => ({ eid: remote, msgType: 1, options: expectedOptions }));
    if (options.length) transactions.push(tx('setEnforcedOptions', [options]));
    return [eid, { owner, adapter, asset, htsTokenId, localDecimals, sharedDecimals: SHARED_DECIMALS, block,
      ready: transactions.length === 0, transactions }];
  })));
}
