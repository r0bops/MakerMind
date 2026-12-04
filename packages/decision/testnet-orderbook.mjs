import { readFile } from 'node:fs/promises';
import { JsonRpcProvider, Wallet } from 'ethers';
import { Pool } from 'pg';
import { prepareExposureStorage } from './exposure-budget.mjs';
import { cancelPostOnlyOrder, placePostOnlyOrder, preparePostOnlyOrder, reconcilePostOnlyCancellation } from './saucerswap-post-only.mjs';

const [command, input, transactionHash, ...extra] = process.argv.slice(2);
if (!['prepare', 'place', 'cancel', 'reconcile'].includes(command) || !input || extra.length ||
    (transactionHash !== undefined && command !== 'reconcile')) {
  console.error('Usage: node packages/decision/testnet-orderbook.mjs <prepare|place|cancel|reconcile> <input.json> [cancellation EVM hash]');
  process.exit(1);
}

const provider = new JsonRpcProvider('https://testnet.hashio.io/api', 296, { batchMaxCount: 1, staticNetwork: true });
let pool;
try {
  let wallet;
  if (!transactionHash) {
    const key = process.env.MAKERMIND_ORDERBOOK_TESTNET_KEY;
    if (!/^0x[0-9a-f]{64}$/i.test(key ?? '')) throw new Error('Set MAKERMIND_ORDERBOOK_TESTNET_KEY to the dedicated testnet wallet key');
    wallet = new Wallet(key);
  }
  const document = JSON.parse(await readFile(input, 'utf8'));
  const dependencies = { rpc: (method, params) => provider.send(method, params), wallet };
  let result;
  if (command === 'prepare') {
    result = await preparePostOnlyOrder({ ...dependencies, intent: document });
  } else {
    const connectionString = process.env.MAKERMIND_ORDERBOOK_DATABASE_URL;
    if (!connectionString) throw new Error('Set MAKERMIND_ORDERBOOK_DATABASE_URL to the existing exposure ledger');
    pool = new Pool({ connectionString, max: 2 });
    await prepareExposureStorage(pool);
    if (transactionHash) {
      result = await reconcilePostOnlyCancellation(pool, { ...dependencies, plan: document, transactionHash });
    } else {
      const operation = command === 'place' ? placePostOnlyOrder : cancelPostOnlyOrder;
      result = await operation(pool, { ...dependencies, plan: document, requestCancellation: command === 'cancel' });
    }
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  console.error(error.shortMessage ?? error.message);
  process.exitCode = 1;
} finally {
  provider.destroy();
  await pool?.end();
}
