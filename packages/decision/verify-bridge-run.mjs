// Checks recorded LayerZero transfers between the bridge vaults against public testnet receipts.
// Usage: node packages/decision/verify-bridge-run.mjs [fixtures/layerzero-bridge-run.json]
import { readFileSync } from 'node:fs';
import { layerZeroRpc, verifyBridgeTransfer } from './layerzero-bridge.mjs';

const file = process.argv[2] ?? new URL('./fixtures/layerzero-bridge-run.json', import.meta.url);
const run = JSON.parse(readFileSync(file, 'utf8'));
const results = [];
for (const { label: vaults, transfers } of run.runs) {
  for (const { label, plan, sourceHash, destinationHash, guid } of transfers) {
    try {
      const result = await verifyBridgeTransfer({ plan, sourceHash, destinationHash,
        sourceRpc: layerZeroRpc(plan.sourceEid), destinationRpc: layerZeroRpc(plan.terms.destination) });
      results.push({ vaults, label, verified: result.state === 'delivered' && result.guid === guid, ...result });
    } catch (error) {
      results.push({ vaults, label, verified: false, sourceHash, error: error.message });
    }
  }
}
console.log(JSON.stringify(results, null, 2));
if (!results.every(({ verified }) => verified)) process.exitCode = 1;
