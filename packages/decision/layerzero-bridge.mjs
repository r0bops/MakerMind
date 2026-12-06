import { setTimeout as delay } from 'node:timers/promises';
import { AbiCoder, Interface, ZeroAddress, concat, getAddress, getCreateAddress, isHexString, keccak256, toQuantity, zeroPadValue } from 'ethers';
import { tokenUnits } from './price-mark.mjs';
import { sha256 } from './trail.mjs';

export const LAYERZERO_TESTNETS = Object.freeze({
  40285: Object.freeze({ chainId: 296, name: 'Hedera', endpoint: '0xbd672d1562dd32c23b563c989d8140122483631d', rpc: 'https://testnet.hashio.io/api' }),
  40451: Object.freeze({ chainId: 46630, name: 'Robinhood', endpoint: '0x3acaaf60502791d199a5a5f0b173d78229ebfe32', rpc: 'https://rpc.testnet.chain.robinhood.com' }),
  40161: Object.freeze({ chainId: 11155111, name: 'Sepolia', endpoint: '0x6edce65403992e310a62460808c4b910d972f10f', rpc: 'https://ethereum-sepolia-rpc.publicnode.com' }),
});

const abi = AbiCoder.defaultAbiCoder();
const endpoint = new Interface([
  'function eid() view returns (uint32)', 'function isSupportedEid(uint32) view returns (bool)',
  'function getSendLibrary(address,uint32) view returns (address)', 'function getReceiveLibrary(address,uint32) view returns (address,bool)',
  'function getConfig(address,address,uint32,uint32) view returns (bytes)',
]);
const TRANSFER_TERMS = '(uint32 destination,uint256 amount,uint256 minimum,uint256 maxNativeFee,uint256 deadline,bytes options)';
const bridge = new Interface([
  'constructor(address owner,address oft,uint32[] destinations,(address vault,bytes32 peer)[] routes)',
  'function oft() view returns (address)', 'function routes(uint32) view returns (address vault,bytes32 peer)',
  'function owner() view returns (address)', 'function executor() view returns (address)', 'function asset() view returns (address)',
  'function nonce() view returns (uint256)', 'function approval() view returns (bytes32)',
  `function quote(${TRANSFER_TERMS} terms) view returns (uint256)`,
  `function approveTransfer(uint256 requestedNonce,${TRANSFER_TERMS} terms)`,
  `function execute(uint256 approvedNonce,${TRANSFER_TERMS} terms) payable returns (bytes32)`,
  'event TransferSent(uint256 indexed nonce,bytes32 indexed guid,uint32 indexed destination,address recipient,uint256 amountSent,uint256 amountReceived)',
]);
const oft = new Interface([
  'function endpoint() view returns (address)', 'function peers(uint32) view returns (bytes32)',
  'function token() view returns (address)', 'function approvalRequired() view returns (bool)',
  'function sharedDecimals() view returns (uint8)', 'function decimalConversionRate() view returns (uint256)',
  'event OFTSent(bytes32 indexed guid,uint32 dstEid,address indexed fromAddress,uint256 amountSentLD,uint256 amountReceivedLD)',
  'event OFTReceived(bytes32 indexed guid,uint32 srcEid,address indexed toAddress,uint256 amountReceivedLD)',
]);
const token = new Interface(['function balanceOf(address) view returns (uint256)']);
const assert = (value, message) => { if (!value) throw new Error(message); };
const address = (value) => getAddress(value).toLowerCase();

const retryableReads = new Set(['eth_call', 'eth_chainId', 'eth_getTransactionReceipt', 'eth_getBlockByNumber',
  'eth_getTransactionByHash', 'eth_getCode', 'eth_getTransactionCount', 'eth_estimateGas', 'eth_gasPrice']);

export function layerZeroRpc(eid, { request = fetch, wait = delay } = {}) {
  const network = LAYERZERO_TESTNETS[eid];
  assert(network, 'Unknown LayerZero testnet EID');
  const override = { 40451: process.env.MAKERMIND_RHC_RPC_URL, 40161: process.env.MAKERMIND_SEPOLIA_RPC_URL }[Number(eid)];
  const url = override || network.rpc;
  return async (method, params) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    let response;
    for (let attempt = 0; ; attempt++) {
      response = await request(url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body, signal: AbortSignal.timeout(12_000) });
      if (response.ok) break;
      await response.body?.cancel();
      const failure = new Error(`${network.name} ${method}: HTTP ${response.status}`);
      if (response.status !== 429 || !retryableReads.has(method) || attempt >= 3) throw failure;
      const header = response.headers.get('retry-after');
      const serverDelay = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
      const backoff = Math.max(1000 * 2 ** attempt, Number.isNaN(serverDelay) ? 0 : serverDelay);
      if (backoff > 10_000) throw failure;
      await wait(backoff);
    }
    const result = await response.json();
    if (result.error || result.result === undefined) throw new Error(`${network.name} ${method}: ${result.error?.message ?? 'missing result'}`);
    return result.result;
  };
}

async function call(rpc, to, iface, method, args = [], block = 'latest') {
  const result = await rpc('eth_call', [{ to, data: iface.encodeFunctionData(method, args) }, block]);
  return iface.decodeFunctionResult(method, result);
}

function parseUln(config) {
  const [[confirmations, requiredCount, optionalCount, optionalThreshold, required, optional]] =
    abi.decode(['(uint64,uint8,uint8,uint8,address[],address[])'], config);
  return { confirmations: Number(confirmations), requiredCount: Number(requiredCount), optionalCount: Number(optionalCount),
    optionalThreshold: Number(optionalThreshold), required: required.map(address), optional: optional.map(address) };
}

export async function inspectLayerZeroDefaults(rpc, eid, remoteEid) {
  const network = LAYERZERO_TESTNETS[eid];
  assert(network && LAYERZERO_TESTNETS[remoteEid] && eid !== remoteEid, 'Unknown LayerZero testnet route');
  const [chainId, code, [actualEid], [supported]] = await Promise.all([
    rpc('eth_chainId', []), rpc('eth_getCode', [network.endpoint, 'latest']), call(rpc, network.endpoint, endpoint, 'eid'),
    call(rpc, network.endpoint, endpoint, 'isSupportedEid', [remoteEid]),
  ]);
  assert(Number(chainId) === network.chainId && Number(actualEid) === eid && code !== '0x' && supported,
    'The RPC did not verify a configured testnet endpoint path');
  const [[send], [receive, isDefault]] = await Promise.all([
    call(rpc, network.endpoint, endpoint, 'getSendLibrary', [ZeroAddress, remoteEid]),
    call(rpc, network.endpoint, endpoint, 'getReceiveLibrary', [ZeroAddress, remoteEid]),
  ]);
  const [[sendConfig], [receiveConfig], [execConfig]] = await Promise.all([
    call(rpc, network.endpoint, endpoint, 'getConfig', [ZeroAddress, send, remoteEid, 2]),
    call(rpc, network.endpoint, endpoint, 'getConfig', [ZeroAddress, receive, remoteEid, 2]),
    call(rpc, network.endpoint, endpoint, 'getConfig', [ZeroAddress, send, remoteEid, 1]),
  ]);
  const [[maxMessageSize, executor]] = abi.decode(['(uint32,address)'], execConfig);
  return { eid, remoteEid, chainId: network.chainId, endpoint: network.endpoint, send: address(send), receive: address(receive), isDefault,
    sendUln: parseUln(sendConfig), receiveUln: parseUln(receiveConfig), executor: address(executor), maxMessageSize: Number(maxMessageSize) };
}

export function prepareBridgeVaultDeployment(contracts, bytecode) {
  const eids = Object.keys(LAYERZERO_TESTNETS).map(Number);
  assert(Object.keys(contracts).length === eids.length && eids.every((eid) => Object.hasOwn(contracts, eid)),
    'Configure an OFT and vault deployment account for each supported testnet');
  assert(isHexString(bytecode, true) && bytecode.length > 2, 'Provide compiled BridgeTransferVault creation bytecode');
  const vaults = Object.fromEntries(eids.map((eid) => {
    const { deployer, owner, oft: adapter, nonce } = contracts[eid];
    const deployment = { from: address(deployer), owner: address(owner), oft: address(adapter),
      nonce: tokenUnits(nonce, 'deployment account nonce').toString() };
    assert([deployment.from, deployment.owner, deployment.oft].every((value) => value !== ZeroAddress),
      'Vault deployment addresses must be nonzero');
    const vault = address(getCreateAddress(deployment));
    return [eid, { ...deployment, vault }];
  }));
  return Object.fromEntries(eids.map((eid) => {
    const { from, owner, oft: adapter, nonce, vault } = vaults[eid];
    const destinations = eids.filter((remote) => remote !== eid);
    const routes = destinations.map((remote) => ({ vault: vaults[remote].vault, peer: zeroPadValue(vaults[remote].oft, 32) }));
    const data = concat([bytecode, bridge.encodeDeploy([owner, adapter, destinations, routes])]);
    return [eid, { vault, oft: adapter, destinations, routes, transaction: { from, chainId: LAYERZERO_TESTNETS[eid].chainId,
      nonce: toQuantity(nonce), data, value: '0x0' } }];
  }));
}

export function buildBridgePlan({ mandate, sourceEid, destinationEid, nonce, amount, minimum, maxNativeFee, deadline, options }) {
  const routes = mandate.vaults;
  const source = routes[sourceEid];
  const destination = routes[destinationEid];
  assert(Number.isSafeInteger(sourceEid) && Number.isSafeInteger(destinationEid) && source && destination &&
    LAYERZERO_TESTNETS[sourceEid] && LAYERZERO_TESTNETS[destinationEid] &&
    sourceEid !== destinationEid, 'Both networks must have an owner-approved vault');
  const route = ({ vault, oft: token }) => ({ vault: address(vault), oft: address(token) });
  const input = tokenUnits(amount, 'transfer amount');
  const output = tokenUnits(minimum, 'minimum received amount');
  const fee = tokenUnits(maxNativeFee, 'maximum native fee');
  const approvalNonce = tokenUnits(nonce, 'approval nonce');
  assert(input > 0n && output > 0n && output <= input && approvalNonce > 0n && Number.isSafeInteger(deadline) && deadline > 0 &&
    isHexString(options, true) && fee > 0n, 'Invalid bridge terms');
  const sourceRoute = route(source);
  const destinationRoute = route(destination);
  assert(Object.values(sourceRoute).every((value) => value !== ZeroAddress) &&
    Object.values(destinationRoute).every((value) => value !== ZeroAddress), 'Bridge vault and OFT must be configured');
  const terms = { destination: destinationEid, amount: input.toString(), minimum: output.toString(),
    maxNativeFee: fee.toString(), deadline, options };
  return { sourceEid, source: sourceRoute, destination: destinationRoute, nonce: approvalNonce.toString(), terms };
}

async function inspectDeployment(rpc, eid, local, remoteEid, remote) {
  const network = LAYERZERO_TESTNETS[eid];
  const [chainId, block] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])]);
  assert(Number(chainId) === network.chainId && block?.number, 'Bridge preflight RPC served the wrong testnet');
  const height = block.number;
  const [[adapter], [receiver, vaultPeer], [endpointAddress], [peer], [shared], [scale], [asset], [oftAsset], [approvalRequired], [endpointEid]] =
    await Promise.all([
      call(rpc, local.vault, bridge, 'oft', [], height), call(rpc, local.vault, bridge, 'routes', [remoteEid], height),
      call(rpc, local.oft, oft, 'endpoint', [], height), call(rpc, local.oft, oft, 'peers', [remoteEid], height),
      call(rpc, local.oft, oft, 'sharedDecimals', [], height), call(rpc, local.oft, oft, 'decimalConversionRate', [], height),
      call(rpc, local.vault, bridge, 'asset', [], height), call(rpc, local.oft, oft, 'token', [], height),
      call(rpc, local.oft, oft, 'approvalRequired', [], height), call(rpc, network.endpoint, endpoint, 'eid', [], height),
    ]);
  const expectedPeer = zeroPadValue(remote.oft, 32);
  assert(address(adapter) === local.oft && address(receiver) === remote.vault && vaultPeer === expectedPeer && peer === expectedPeer &&
    address(endpointAddress) === network.endpoint && Number(endpointEid) === eid && address(asset) === address(oftAsset) && scale > 0n,
  'Deployed vault, asset, endpoint or OFT peer differs from the mandate');
  if (network.chainId === 296) {
    assert(address(asset) !== local.oft && approvalRequired, 'Hedera must use the external HTS connector asset');
  }
  return { block, shared, scale, asset: address(asset) };
}

export async function prepareBridgeAction({ plan, sourceRpc, destinationRpc, stage }) {
  assert(['approve', 'execute'].includes(stage), 'Choose owner approval or executor submission');
  const { sourceEid, source, destination, nonce, terms } = plan;
  const rebuilt = buildBridgePlan({ mandate: { vaults: { [sourceEid]: source, [terms.destination]: destination } },
    sourceEid, destinationEid: terms.destination, nonce, ...terms });
  assert(bridgePlanHash(rebuilt) === bridgePlanHash(plan), 'Invalid or noncanonical bridge plan');
  const [sender, receiver] = await Promise.all([
    inspectDeployment(sourceRpc, sourceEid, source, terms.destination, destination),
    inspectDeployment(destinationRpc, terms.destination, destination, sourceEid, source),
  ]);
  const amount = BigInt(terms.amount);
  const sharedAmount = amount / sender.scale;
  const htsMax = 2n ** 63n - 1n;
  assert(sender.shared === receiver.shared && amount % sender.scale === 0n && sharedAmount <= 2n ** 64n - 1n &&
    (sourceEid !== 40285 || amount <= htsMax) && (terms.destination !== 40285 || sharedAmount * receiver.scale <= htsMax),
  'Transfer contains OFT dust or exceeds a shared-decimal or HTS amount limit');
  assert(BigInt(terms.deadline) > BigInt(sender.block.timestamp), 'The bridge plan expired on the source chain');
  const height = sender.block.number;
  const [[owner], [executor], [currentNonce], [approval], [fee], [balance]] = await Promise.all([
    call(sourceRpc, source.vault, bridge, 'owner', [], height), call(sourceRpc, source.vault, bridge, 'executor', [], height),
    call(sourceRpc, source.vault, bridge, 'nonce', [], height), call(sourceRpc, source.vault, bridge, 'approval', [], height),
    call(sourceRpc, source.vault, bridge, 'quote', [terms], height), call(sourceRpc, sender.asset, token, 'balanceOf', [source.vault], height),
  ]);
  assert(address(owner) !== ZeroAddress && address(executor) !== ZeroAddress && balance >= amount && fee <= BigInt(terms.maxNativeFee),
    'The vault lacks an owner, executor, inventory or a fee within the mandate');
  const chainId = LAYERZERO_TESTNETS[sourceEid].chainId;
  const expectedApproval = keccak256(abi.encode(['uint256', 'address', 'uint256', TRANSFER_TERMS], [chainId, source.vault, nonce, terms]));
  const proposedNonce = BigInt(nonce);
  assert(stage === 'approve' ? proposedNonce === currentNonce + 1n : proposedNonce === currentNonce && approval === expectedApproval,
    'The on-chain approval is missing or the bridge nonce differs');
  const value = stage === 'approve' ? 0n : fee * (chainId === 296 ? 10_000_000_000n : 1n);
  return { stage, planHash: bridgePlanHash(plan), approval: expectedApproval, owner: address(owner), sourceBlock: height,
    destinationBlock: receiver.block.number, destinationAmount: (sharedAmount * receiver.scale).toString(),
    transaction: { chainId, from: address(stage === 'approve' ? owner : executor), to: source.vault,
      data: bridge.encodeFunctionData(stage === 'approve' ? 'approveTransfer' : 'execute', [nonce, terms]), value: toQuantity(value) } };
}

const events = (receipt, emitter, iface, event) => receipt.logs
  .filter(({ address: item, topics }) => address(item) === emitter && topics[0] === iface.getEvent(event).topicHash)
  .map((log) => iface.parseLog(log).args);

async function finalized(rpc, hash, eid) {
  assert(isHexString(hash, 32) && LAYERZERO_TESTNETS[eid], 'Expected a testnet transaction hash');
  const [receipt, [localEid], chain, final] = await Promise.all([
    rpc('eth_getTransactionReceipt', [hash]), call(rpc, LAYERZERO_TESTNETS[eid].endpoint, endpoint, 'eid'),
    rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['finalized', false]),
  ]);
  assert(Number(localEid) === eid && Number(chain) === LAYERZERO_TESTNETS[eid].chainId &&
    receipt?.blockHash && final?.number && BigInt(receipt.blockNumber) <= BigInt(final.number), 'Bridge receipt is not finalized on the expected testnet');
  assert(receipt.transactionHash?.toLowerCase() === hash.toLowerCase(), 'Bridge receipt identifies a different transaction');
  const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  assert(block?.hash === receipt.blockHash, 'Bridge receipt is outside the canonical chain');
  return { receipt, block };
}

export async function verifyBridgeTransfer({ plan, sourceRpc, destinationRpc, sourceHash, destinationHash }) {
  const { sourceEid, source, destination, nonce, terms } = plan;
  const destinationEid = terms.destination;
  const { receipt: sent, block: sentAt } = await finalized(sourceRpc, sourceHash, sourceEid);
  const sourceTimestamp = Number(sentAt.timestamp);
  assert(Number.isSafeInteger(sourceTimestamp) && sourceTimestamp > 0, 'Source bridge block timestamp is invalid');
  const [tx, [executor]] = await Promise.all([sourceRpc('eth_getTransactionByHash', [sourceHash]),
    call(sourceRpc, source.vault, bridge, 'executor', [], sent.blockNumber)]);
  // Hedera contract values are tinybars. The JSON-RPC Relay reports transaction value in weibars.
  const valueFactor = LAYERZERO_TESTNETS[sourceEid].chainId === 296 ? 10_000_000_000n : 1n;
  assert(tx?.hash?.toLowerCase() === sourceHash.toLowerCase() && tx.blockHash === sent.blockHash && address(tx.to) === source.vault && address(tx.from) === address(executor) &&
    tx.input === bridge.encodeFunctionData('execute', [nonce, terms]) && BigInt(tx.value) % valueFactor === 0n &&
    BigInt(tx.value) <= BigInt(terms.maxNativeFee) * valueFactor,
  'Source transaction does not match the approved bridge terms');
  if (sent.status === '0x0') return { state: 'reverted', sourceHash, sourceTimestamp, sequence: BigInt(sent.blockNumber).toString() };
  assert(sent.status === '0x1', 'Source receipt status is unknown');
  const [[recordedVault, recordedPeer], [sourceOft], [sourceEndpoint], [sourcePeer]] = await Promise.all([
    call(sourceRpc, source.vault, bridge, 'routes', [destinationEid], sent.blockNumber),
    call(sourceRpc, source.vault, bridge, 'oft', [], sent.blockNumber),
    call(sourceRpc, source.oft, oft, 'endpoint', [], sent.blockNumber),
    call(sourceRpc, source.oft, oft, 'peers', [destinationEid], sent.blockNumber),
  ]);
  assert(address(recordedVault) === destination.vault && recordedPeer === zeroPadValue(destination.oft, 32) &&
    address(sourceOft) === source.oft && address(sourceEndpoint) === LAYERZERO_TESTNETS[sourceEid].endpoint && sourcePeer === recordedPeer,
  'The source vault or OFT did not use the approved destination route');
  const [vaultEvent] = events(sent, source.vault, bridge, 'TransferSent');
  const [outbound] = events(sent, source.oft, oft, 'OFTSent');
  assert(vaultEvent && outbound && outbound.guid === vaultEvent.guid && vaultEvent.nonce === BigInt(nonce) &&
    Number(vaultEvent.destination) === destinationEid && Number(outbound.dstEid) === destinationEid &&
    address(vaultEvent.recipient) === destination.vault && address(outbound.fromAddress) === source.vault &&
    outbound.amountSentLD === BigInt(terms.amount) && vaultEvent.amountSent === outbound.amountSentLD &&
    vaultEvent.amountReceived === outbound.amountReceivedLD && outbound.amountReceivedLD >= BigInt(terms.minimum),
  'Source OFT event does not match the vault transfer');
  if (!destinationHash) return { state: 'in-transit', sourceHash, guid: outbound.guid, sourceTimestamp };

  const { receipt: arrived, block: arrivedAt } = await finalized(destinationRpc, destinationHash, destinationEid);
  assert(arrived.status === '0x1', 'Destination receipt does not prove delivery');
  const delivered = events(arrived, destination.oft, oft, 'OFTReceived').filter(({ guid }) => guid === outbound.guid);
  const [[sourceScale], [destinationScale], [sourceShared], [destinationShared], [destinationEndpoint], [destinationOft]] = await Promise.all([
    call(sourceRpc, source.oft, oft, 'decimalConversionRate', [], sent.blockNumber),
    call(destinationRpc, destination.oft, oft, 'decimalConversionRate', [], arrived.blockNumber),
    call(sourceRpc, source.oft, oft, 'sharedDecimals', [], sent.blockNumber),
    call(destinationRpc, destination.oft, oft, 'sharedDecimals', [], arrived.blockNumber),
    call(destinationRpc, destination.oft, oft, 'endpoint', [], arrived.blockNumber),
    call(destinationRpc, destination.vault, bridge, 'oft', [], arrived.blockNumber),
  ]);
  assert(delivered.length === 1 && address(delivered[0].toAddress) === destination.vault && Number(delivered[0].srcEid) === sourceEid &&
    sourceShared === destinationShared && sourceScale > 0n && destinationScale > 0n &&
    delivered[0].amountReceivedLD * sourceScale === outbound.amountReceivedLD * destinationScale &&
    address(destinationEndpoint) === LAYERZERO_TESTNETS[destinationEid].endpoint &&
    address(destinationOft) === destination.oft, 'Destination OFT or vault credit does not match the approved transfer');
  const destinationTimestamp = Number(arrivedAt.timestamp);
  const elapsedSeconds = destinationTimestamp - sourceTimestamp;
  assert(Number.isSafeInteger(elapsedSeconds) && elapsedSeconds >= 0, 'Destination block predates the source send');
  return { state: 'delivered', sourceHash, destinationHash, guid: outbound.guid, amount: delivered[0].amountReceivedLD.toString(),
    sourceTimestamp, destinationTimestamp, elapsedSeconds, sequence: BigInt(arrived.blockNumber).toString() };
}

export async function findBridgeDestination({ sourceEid, destinationEid, sourceHash, guid }, request = fetch) {
  assert(Number.isSafeInteger(sourceEid) && Number.isSafeInteger(destinationEid) && sourceEid !== destinationEid &&
    LAYERZERO_TESTNETS[sourceEid] && LAYERZERO_TESTNETS[destinationEid] &&
    isHexString(sourceHash, 32) && isHexString(guid, 32), 'Expected a LayerZero testnet route, source transaction and GUID');
  const response = await request(`https://scan-testnet.layerzero-api.com/v1/messages/tx/${sourceHash}`,
    { redirect: 'error', signal: AbortSignal.timeout(12_000) });
  if (response.status === 404 && (await response.json().catch(() => null))?.code === 4040) {
    return { scanStatus: 'NOT_INDEXED', destinationHash: null };
  }
  assert(response.ok, `LayerZero Scan testnet: HTTP ${response.status}`);
  const { data } = await response.json();
  assert(Array.isArray(data), 'LayerZero Scan testnet returned an invalid message list');
  const matchesHash = (value, expected) => isHexString(value, 32) && value.toLowerCase() === expected.toLowerCase();
  const matches = data.filter((message) => matchesHash(message?.guid, guid) &&
    message.pathway?.srcEid === sourceEid && message.pathway?.dstEid === destinationEid &&
    matchesHash(message.source?.tx?.txHash, sourceHash));
  assert(matches.length <= 1, 'LayerZero Scan testnet returned ambiguous messages for this GUID');
  if (!matches.length) return { scanStatus: 'NOT_INDEXED', destinationHash: null };

  const [message] = matches;
  const scanStatus = message.status?.name;
  assert(typeof scanStatus === 'string' && scanStatus.length > 0, 'LayerZero Scan testnet returned an invalid message status');
  if (scanStatus !== 'DELIVERED') return { scanStatus, destinationHash: null };
  const destinationHash = message.destination?.tx?.txHash;
  assert(isHexString(destinationHash, 32), 'LayerZero Scan testnet marked delivery without a valid destination transaction');
  return { scanStatus, destinationHash: destinationHash.toLowerCase() };
}

export const bridgePlanHash = (plan) => sha256(plan);
