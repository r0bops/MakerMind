import { Interface, toQuantity } from 'ethers';
import { inspectLayerZeroDefaults, layerZeroRpc, LAYERZERO_TESTNETS } from './layerzero-bridge.mjs';

const [mode, ...extra] = process.argv.slice(2);
if (extra.length || (mode !== undefined && mode !== '--settlement')) {
  throw new Error('Usage: node packages/decision/check-layerzero-testnets.mjs [--settlement]');
}

const eids = Object.keys(LAYERZERO_TESTNETS).map(Number);
const endpoint = new Interface(['function eid() view returns (uint32)']);

async function settlementProbe(eid) {
  const network = LAYERZERO_TESTNETS[eid];
  const rpc = layerZeroRpc(eid);
  const report = { network: network.name, eid, chainId: network.chainId };
  try {
    const [chainId, final] = await Promise.all([
      rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['finalized', false]),
    ]);
    if (Number(chainId) !== network.chainId) throw new Error(`Unexpected chain ID ${chainId}`);
    if (!final?.number || !final.hash) throw new Error('Missing finalized block header');
    report.finalizedBlock = final.number;

    // Use a numeric block tag as the receipt verifier does, even if finalized and latest coincide.
    const number = toQuantity(BigInt(final.number) - 10n);
    report.probeBlock = number;
    const block = await rpc('eth_getBlockByNumber', [number, false]);
    if (!block?.hash || BigInt(block.number) !== BigInt(number)) throw new Error('Missing historical block header');
    report.probeHash = block.hash;
    report.probeTimestamp = new Date(Number(block.timestamp) * 1000).toISOString();
    const result = await rpc('eth_call', [{ to: network.endpoint, data: endpoint.encodeFunctionData('eid') }, number]);
    const [actualEid] = endpoint.decodeFunctionResult('eid', result);
    if (Number(actualEid) !== eid) throw new Error(`Unexpected endpoint EID ${actualEid}`);
    return { ...report, ready: true };
  } catch (error) {
    return { ...report, ready: false, error: error.message };
  }
}

if (mode === '--settlement') {
  const reports = await Promise.all(eids.map(settlementProbe));
  console.log(JSON.stringify(reports, null, 2));
  if (reports.some(({ ready }) => !ready)) process.exitCode = 1;
} else {
  const paths = await Promise.all(eids.flatMap((eid) => eids.filter((remote) => remote !== eid)
    .map((remote) => inspectLayerZeroDefaults(layerZeroRpc(eid), eid, remote))));
  console.log(JSON.stringify(paths, null, 2));
}
