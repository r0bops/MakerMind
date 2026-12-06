// Checks a recorded LayerZero round trip between two bridge vaults against public testnet receipts.
// Usage: node packages/decision/verify-bridge-run.mjs [fixtures/layerzero-bridge-run.json]
import { readFileSync } from 'node:fs';
import { layerZeroRpc, verifyBridgeTransfer } from './layerzero-bridge.mjs';

const file = process.argv[2] ?? new URL('./fixtures/layerzero-bridge-run.json', import.meta.url);
const run = JSON.parse(readFileSync(file, 'utf8'));
const results = [];
for (const { label, plan, sourceHash, destinationHash, guid } of run.transfers) {
  const result = await verifyBridgeTransfer({ plan, sourceHash, destinationHash,
    sourceRpc: layerZeroRpc(plan.sourceEid), destinationRpc: layerZeroRpc(plan.terms.destination) });
  if (result.state !== 'delivered' || result.guid !== guid) throw new Error(`${label}: delivery was not verified`);
  results.push({ label, ...result });
}
console.log(JSON.stringify(results, null, 2));
