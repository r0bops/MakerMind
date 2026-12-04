import { AbiCoder, Interface, ZeroAddress, getAddress, isHexString, zeroPadValue } from 'ethers';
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
const bridge = new Interface([
  'function oft() view returns (address)', 'function routes(uint32) view returns (address vault,bytes32 peer)',
  'function execute(uint256 approvedNonce,(uint32 destination,uint256 amount,uint256 minimum,uint256 maxNativeFee,uint256 deadline,bytes options) terms) payable returns (bytes32)',
  'event TransferSent(uint256 indexed nonce,bytes32 indexed guid,uint32 indexed destination,address recipient,uint256 amountSent,uint256 amountReceived)',
]);
const oft = new Interface([
  'function endpoint() view returns (address)', 'function peers(uint32) view returns (bytes32)',
  'function sharedDecimals() view returns (uint8)', 'function decimalConversionRate() view returns (uint256)',
  'event OFTSent(bytes32 indexed guid,uint32 dstEid,address indexed fromAddress,uint256 amountSentLD,uint256 amountReceivedLD)',
  'event OFTReceived(bytes32 indexed guid,uint32 srcEid,address indexed toAddress,uint256 amountReceivedLD)',
]);
const assert = (value, message) => { if (!value) throw new Error(message); };
const address = (value) => getAddress(value).toLowerCase();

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
  const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  assert(block?.hash === receipt.blockHash, 'Bridge receipt is outside the canonical chain');
  return { receipt, block };
}

export async function verifyBridgeTransfer({ plan, sourceRpc, destinationRpc, sourceHash, destinationHash }) {
  const { sourceEid, source, destination, nonce, terms } = plan;
  const destinationEid = terms.destination;
  const { receipt: sent, block: sentAt } = await finalized(sourceRpc, sourceHash, sourceEid);
  const tx = await sourceRpc('eth_getTransactionByHash', [sourceHash]);
  // Hedera contract values are tinybars. The JSON-RPC Relay reports transaction value in weibars.
  const valueFactor = LAYERZERO_TESTNETS[sourceEid].chainId === 296 ? 10_000_000_000n : 1n;
  assert(tx?.blockHash === sent.blockHash && address(tx.to) === source.vault &&
    tx.input === bridge.encodeFunctionData('execute', [nonce, terms]) && BigInt(tx.value) % valueFactor === 0n &&
    BigInt(tx.value) <= BigInt(terms.maxNativeFee) * valueFactor,
  'Source transaction does not match the approved bridge terms');
  if (sent.status === '0x0') return { state: 'reverted', sourceHash, sequence: BigInt(sent.blockNumber).toString() };
  assert(sent.status === '0x1', 'Source receipt status is unknown');
  const [recordedVault, recordedPeer] = await call(sourceRpc, source.vault, bridge, 'routes', [destinationEid], sent.blockNumber);
  const [sourceOft] = await call(sourceRpc, source.vault, bridge, 'oft', [], sent.blockNumber);
  assert(address(recordedVault) === destination.vault && recordedPeer === zeroPadValue(destination.oft, 32) &&
    address(sourceOft) === source.oft, 'The source vault did not allow the destination');
  const [vaultEvent] = events(sent, source.vault, bridge, 'TransferSent');
  const [outbound] = events(sent, source.oft, oft, 'OFTSent');
  assert(vaultEvent && outbound && outbound.guid === vaultEvent.guid && vaultEvent.nonce === BigInt(nonce) &&
    Number(vaultEvent.destination) === destinationEid && Number(outbound.dstEid) === destinationEid &&
    address(vaultEvent.recipient) === destination.vault && address(outbound.fromAddress) === source.vault &&
    outbound.amountSentLD === BigInt(terms.amount) && vaultEvent.amountSent === outbound.amountSentLD &&
    vaultEvent.amountReceived === outbound.amountReceivedLD && outbound.amountReceivedLD >= BigInt(terms.minimum),
  'Source OFT event does not match the vault transfer');
  if (!destinationHash) return { state: 'in-transit', sourceHash, guid: outbound.guid };

  const { receipt: arrived, block: arrivedAt } = await finalized(destinationRpc, destinationHash, destinationEid);
  assert(arrived.status === '0x1', 'Destination receipt does not prove delivery');
  const delivered = events(arrived, destination.oft, oft, 'OFTReceived').filter(({ guid }) => guid === outbound.guid);
  const [[sourceScale], [destinationScale], [sourceShared], [destinationShared], [sourceEndpoint], [destinationEndpoint], [destinationOft]] = await Promise.all([
    call(sourceRpc, source.oft, oft, 'decimalConversionRate', [], sent.blockNumber),
    call(destinationRpc, destination.oft, oft, 'decimalConversionRate', [], arrived.blockNumber),
    call(sourceRpc, source.oft, oft, 'sharedDecimals', [], sent.blockNumber),
    call(destinationRpc, destination.oft, oft, 'sharedDecimals', [], arrived.blockNumber),
    call(sourceRpc, source.oft, oft, 'endpoint', [], sent.blockNumber),
    call(destinationRpc, destination.oft, oft, 'endpoint', [], arrived.blockNumber),
    call(destinationRpc, destination.vault, bridge, 'oft', [], arrived.blockNumber),
  ]);
  assert(delivered.length === 1 && address(delivered[0].toAddress) === destination.vault && Number(delivered[0].srcEid) === sourceEid &&
    sourceShared === destinationShared && sourceScale > 0n && destinationScale > 0n &&
    delivered[0].amountReceivedLD * sourceScale === outbound.amountReceivedLD * destinationScale &&
    address(sourceEndpoint) === LAYERZERO_TESTNETS[sourceEid].endpoint && address(destinationEndpoint) === LAYERZERO_TESTNETS[destinationEid].endpoint &&
    address(destinationOft) === destination.oft, 'Destination OFT or vault credit does not match the approved transfer');
  const elapsedSeconds = Number(arrivedAt.timestamp) - Number(sentAt.timestamp);
  assert(Number.isSafeInteger(elapsedSeconds) && elapsedSeconds >= 0, 'Destination block predates the source send');
  return { state: 'delivered', sourceHash, destinationHash, guid: outbound.guid, amount: delivered[0].amountReceivedLD.toString(),
    elapsedSeconds, sequence: BigInt(arrived.blockNumber).toString() };
}

export const bridgePlanHash = (plan) => sha256(plan);
