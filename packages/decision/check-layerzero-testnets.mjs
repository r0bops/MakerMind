import { inspectLayerZeroDefaults, LAYERZERO_TESTNETS } from './layerzero-bridge.mjs';

const eids = Object.keys(LAYERZERO_TESTNETS).map(Number);
const paths = await Promise.all(eids.flatMap((eid) => {
  const network = LAYERZERO_TESTNETS[eid];
  const rpc = async (method, params) => {
    const response = await fetch(network.rpc, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12_000) });
    const result = await response.json();
    if (result.error || result.result === undefined) throw new Error(`${network.name} ${method}: ${result.error?.message ?? 'missing result'}`);
    return result.result;
  };
  return eids.filter((remote) => remote !== eid).map((remote) => inspectLayerZeroDefaults(rpc, eid, remote));
}));
console.log(JSON.stringify(paths, null, 2));
