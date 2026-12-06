import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Interface, Wallet, isHexString } from 'ethers';
import { Pool } from 'pg';
import { prepareExposureStorage, reconcileBridgeExposure } from './exposure-budget.mjs';
import { submitBridgeTransfer } from './bridge-executor.mjs';
import { prepareBridgeTokenDeployment, prepareBridgeTokenWiring } from './bridge-tokens.mjs';
import { findBridgeDestination, layerZeroRpc, LAYERZERO_TESTNETS, prepareBridgeAction, prepareBridgeVaultDeployment, verifyBridgeTransfer } from './layerzero-bridge.mjs';

const oft = new Interface(['function endpoint() view returns (address)']);

const [, , mode, input, sourceHash, destinationHash] = process.argv;
if (!input || !['token-deployment', 'token-wiring', 'deployment', 'approve', 'execute', 'submit', 'verify', 'discover', 'reconcile'].includes(mode)) {
  throw new Error('Use bridge-testnet.mjs token-deployment <tokens.json> <artifact-directory> | token-wiring <deployed-tokens.json> | deployment <contracts.json> | approve|execute <plan.json> | submit <reservation.json> | verify <plan.json> <source hash> [destination hash] | discover <plan.json> <source hash> | reconcile <reservation.json> <source hash> [destination hash]');
}
const data = JSON.parse(readFileSync(input, 'utf8'));
async function withBridgeStorage(operation) {
  const connectionString = process.env.MAKERMIND_BRIDGE_ACTIVITY_DATABASE_URL;
  if (!connectionString) throw new Error('Set MAKERMIND_BRIDGE_ACTIVITY_DATABASE_URL to the shared exposure ledger');
  const pool = new Pool({ connectionString });
  try {
    await prepareExposureStorage(pool);
    return await operation(pool);
  } finally { await pool.end(); }
}
let result;
if (mode === 'token-deployment') {
  if (!sourceHash) throw new Error('Provide the directory output by build-bridge-tokens.sh');
  const bytecode = (filename) => JSON.parse(readFileSync(join(sourceHash, filename), 'utf8')).bytecode.object;
  result = await prepareBridgeTokenDeployment(data, { htsBytecode: bytecode('MyHTSConnectorOFT.json'), evmBytecode: bytecode('MyOFT.json') });
} else if (mode === 'token-wiring') {
  result = await prepareBridgeTokenWiring(data);
} else if (mode === 'deployment') {
  const artifact = new URL('../foundry/out/BridgeTransferVault.sol/BridgeTransferVault.json', import.meta.url);
  const { bytecode } = JSON.parse(readFileSync(artifact, 'utf8'));
  result = prepareBridgeVaultDeployment(data, bytecode.object);
  await Promise.all(Object.entries(result).map(async ([eid, { oft: adapter, transaction }]) => {
    const rpc = layerZeroRpc(eid);
    const [chainId, nonce, code] = await Promise.all([rpc('eth_chainId', []),
      rpc('eth_getTransactionCount', [transaction.from, 'pending']), rpc('eth_getCode', [adapter, 'latest'])]);
    if (Number(chainId) !== transaction.chainId || BigInt(nonce) !== BigInt(transaction.nonce)) {
      throw new Error(`Pending deployer nonce or chain ID changed on EID ${eid}`);
    }
    if (code === '0x') throw new Error(`Deploy the OFT on EID ${eid} before preparing its vault`);
    const [endpoint] = oft.decodeFunctionResult('endpoint', await rpc('eth_call', [
      { to: adapter, data: oft.encodeFunctionData('endpoint') }, 'latest',
    ]));
    if (endpoint.toLowerCase() !== LAYERZERO_TESTNETS[eid].endpoint) throw new Error(`OFT uses a different endpoint on EID ${eid}`);
  }));
} else {
  const plan = mode === 'submit' || mode === 'reconcile' ? data.plan : data;
  const request = { plan, sourceRpc: layerZeroRpc(plan.sourceEid), destinationRpc: layerZeroRpc(plan.terms.destination) };
  if (mode === 'submit') {
    const loadWallet = () => {
      const key = process.env.MAKERMIND_BRIDGE_EXECUTOR_KEY;
      if (!isHexString(key, 32)) throw new Error('Set MAKERMIND_BRIDGE_EXECUTOR_KEY to sign a new testnet bridge transfer');
      return new Wallet(key);
    };
    result = await withBridgeStorage((pool) => submitBridgeTransfer(pool, { ...request, job: data, loadWallet }));
  } else if (mode === 'verify' || mode === 'discover' || mode === 'reconcile') {
    if (!isHexString(sourceHash, 32) || (destinationHash && (mode === 'discover' || !isHexString(destinationHash, 32)))) {
      throw new Error(mode === 'discover' ? 'Supply only the source transaction hash for discovery' :
        'Supply the source transaction hash and optional destination transaction hash');
    }
    const evidence = { ...request, sourceHash, destinationHash };
    if (mode === 'reconcile') {
      if (typeof data.owner !== 'string' || !data.owner || typeof data.id !== 'string' || !data.id) {
        throw new Error('Provide the exposure reservation owner and ID');
      }
      result = await withBridgeStorage((pool) => reconcileBridgeExposure(pool, { ...evidence, owner: data.owner, id: data.id, discoverDestination: findBridgeDestination }));
    } else {
      result = await verifyBridgeTransfer(evidence);
      if (mode === 'discover' && result.state === 'in-transit') {
        const candidate = await findBridgeDestination({ sourceEid: plan.sourceEid, destinationEid: plan.terms.destination,
          sourceHash, guid: result.guid });
        if (candidate.destinationHash) {
          result = await verifyBridgeTransfer({ ...evidence, destinationHash: candidate.destinationHash });
        }
        result = { ...result, scanStatus: candidate.scanStatus };
      }
    }
  } else {
    result = await prepareBridgeAction({ ...request, stage: mode });
  }
}
console.log(JSON.stringify(result, null, 2));
