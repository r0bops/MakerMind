import { Interface, toQuantity } from 'ethers';
import { hederaAddress, hedgeValueBps, verifyHedgeReceipts } from '../../decision/hedge-receipt.mjs';
import { decodeRangeReceipt, RANGE_CHANGED_TOPIC } from '../../decision/range-receipt.mjs';
import market from '../../decision/fixtures/hedera-depeg-market-run.json' with { type: 'json' };
import desk from '../../decision/fixtures/hedera-depeg-desk-run.json' with { type: 'json' };
import hedge from '../../decision/fixtures/hedera-spot-hedge-run.json' with { type: 'json' };

const NETWORK = 'hedera:testnet';
const EXPLORER = 'https://hashscan.io/testnet/transaction/';
const HASH = /^0x[a-f0-9]{64}$/;
const TIMESTAMP = /^\d{10}\.\d{9}$/;
const token = new Interface(['function balanceOf(address) view returns (uint256)']);
const vaultOwner = new Interface(['function owner() view returns(address)']);

export async function readActivityVaultOwner(vault, query, signal) {
  if (!/^0\.0\.\d+$/.test(vault)) throw new Error('Invalid activity vault account ID');
  const contract = await query(`contracts/${vault}`);
  if (contract.contract_id !== vault || contract.deleted || !/^0x[0-9a-f]{40}$/i.test(contract.evm_address)) {
    throw new Error('Activity vault metadata did not match');
  }
  const [chainId, result] = await Promise.all([rpc('eth_chainId', [], signal),
    rpc('eth_call', [{ to: contract.evm_address, data: vaultOwner.encodeFunctionData('owner') }, 'latest'], signal)]);
  if (chainId !== '0x128') throw new Error('Testnet activity RPC required');
  const [address] = vaultOwner.decodeFunctionResult('owner', result);
  const account = await query(`accounts/${address}`);
  if (account.deleted || !/^0\.0\.\d+$/.test(account.account)) throw new Error('Activity vault owner unavailable');
  return account.account;
}

const nativeId = (id) => id.replace('@', '-').replace(/\.(\d{9})$/, '-$1');
const consensusIso = (timestamp) => new Date(Number(timestamp) * 1000).toISOString();

async function rpc(method, params, signal) {
  const timeout = AbortSignal.timeout(10000);
  const response = await fetch('https://testnet.hashio.io/api', { method: 'POST', cache: 'no-store', redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (!response.ok) throw new Error(`Hedera JSON-RPC returned HTTP ${response.status}`);
  const reply = await response.json();
  if (reply.error || reply.result === undefined) throw new Error('Hedera JSON-RPC did not return the historical state');
  return reply.result;
}

export function rangeActivity(vault = process.env.MAKERMIND_RANGE_VAULT_ID || '0.0.11722277') {
  let contract;
  let cursor;
  let nextPage;
  return async (query) => {
    if (!/^0\.0\.\d+$/.test(vault)) throw new Error('Invalid range vault account ID');
    contract ??= await query(`contracts/${vault}`);
    if (contract.contract_id !== vault || !/^0x[a-f0-9]{40}$/i.test(contract.evm_address) || contract.deleted) {
      throw new Error('Range vault metadata did not match the configured testnet deployment');
    }
    const path = `contracts/${vault}/results/logs`;
    const after = cursor ? `&timestamp=gt:${cursor.timestamp}` : '';
    const { logs, links } = await query(nextPage ?? `${path}?limit=100&order=asc${after}`);
    const next = links?.next;
    if (next && !next.startsWith(`/api/v1/${path}?`)) throw new Error('Invalid range log pagination link');
    let latest = cursor;
    const events = [];
    for (const row of logs) {
      if (!TIMESTAMP.test(row.timestamp) || !Number.isSafeInteger(row.index) ||
          (latest && (row.timestamp < latest.timestamp || (row.timestamp === latest.timestamp && row.index <= latest.index)))) continue;
      latest = { timestamp: row.timestamp, index: row.index };
      if (row.contract_id !== vault || row.topics?.[0] !== RANGE_CHANGED_TOPIC || !HASH.test(row.transaction_hash)) continue;
      const receipt = await query(`contracts/results/${row.transaction_hash}`);
      const change = decodeRangeReceipt(row, receipt, contract);
      if (!change) continue;
      const id = `range:${row.transaction_hash}`;
      events.push({ id, decisionId: id, type: 'position.changed', actor: 'Executor', network: NETWORK, scope: 'owner-vault',
        source: 'hedera-mirror-node', vault, at: consensusIso(row.timestamp), payload: { ...change, venue: 'SaucerSwap V2' },
        txUrl: EXPLORER + row.transaction_hash });
    }
    cursor = latest;
    nextPage = next ? next.slice('/api/v1/'.length) : undefined;
    return events;
  };
}

export function hedgeActivity() {
  let emitted = false;
  return async (query, signal) => {
    if (emitted) return [];
    const { plan, receipts, settled } = hedge;
    const [withdrawal, swap, chainId] = await Promise.all([
      query(`contracts/results/${nativeId(receipts.withdrawal)}`), query(`contracts/results/${nativeId(receipts.swap)}`),
      rpc('eth_chainId', [], signal),
    ]);
    if (chainId !== '0x128' || swap.hash !== settled.swapHash || withdrawal.hash !== settled.withdrawalHash || !TIMESTAMP.test(swap.timestamp)) {
      throw new Error('Hedge receipt differs from the recorded testnet run');
    }
    const { paid, output } = verifyHedgeReceipts({ plan, receipts, withdrawal, swap, market, vault: desk.vault });
    const data = token.encodeFunctionData('balanceOf', [hederaAddress(desk.vault)]);
    const readPortfolio = (block) => Promise.all([market.base, market.quote].map(async (id) => {
      const result = await rpc('eth_call', [{ to: hederaAddress(id), data }, block], signal);
      return token.decodeFunctionResult('balanceOf', result)[0];
    }));
    const [before, after] = await Promise.all([readPortfolio(plan.marketBlock), readPortfolio(toQuantity(swap.block_number))]);
    if (after[0] !== before[0] - paid || after[1] !== before[1] + output) throw new Error('Hedge token movements do not reconcile');
    const reference = plan.price.reference;
    const beforeBps = hedgeValueBps(before, reference).bps;
    const afterBps = hedgeValueBps(after, reference).bps;
    if (String(beforeBps) !== plan.decision.beforeBps || String(afterBps) !== settled.markBaseBps) {
      throw new Error('Hedge exposure differs from the recorded testnet run');
    }
    emitted = true;
    return [{ id: `hedge:${swap.hash}`, decisionId: 'spot-hedge-testnet', type: 'hedge.updated', actor: 'Quant engine',
      network: NETWORK, scope: 'owner-vault', source: 'hedera-mirror-node', vault: desk.vault, owner: plan.owner, at: consensusIso(swap.timestamp), txUrl: EXPLORER + swap.hash,
      payload: { beforePct: (Number(beforeBps) / 100).toFixed(2), afterPct: (Number(afterBps) / 100).toFixed(2),
        unit: 'base exposure', reference: 'Recorded USDC/USD price' } }];
  };
}
