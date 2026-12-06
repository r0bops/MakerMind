import { PublicKey } from '@hiero-ledger/sdk';
import { formatUnits } from 'ethers';
import { openBridgeActivityReader, openVenueShiftActivityReader } from '../../decision/bridge-activity-reader.mjs';
import { readAgentMessage, verifyConnection } from '../../decision/coordination.mjs';
import { openSignalBudgetReader } from '../../decision/signal-budget-reader.mjs';
import { SIGNAL_BUYER, SIGNAL_MERCHANT, validateSignalTransfer } from '../../decision/signal-receipt.mjs';
import { deskExpiryMillis } from '../../decision/desk-expiry.mjs';
import { hasRecordSignature } from '../../decision/trail.mjs';
import { openWorkerActivityReader } from '../../decision/worker-activity.mjs';
import inventory from '../../decision/fixtures/hedera-inventory-run.json' with { type: 'json' };
import { hedgeActivity, rangeActivity, readActivityVaultOwner } from './hedera-portfolio.js';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const NETWORK = 'hedera:testnet';
const AUDIT = { topic: inventory.topic, executor: inventory.executor };
const COORDINATION = inventory.coordination;
const HASH = /^[a-f0-9]{64}$/;
const DECIMAL = /^\d+$/;
const DATA_LABELS = new Map([
  ['/signals/reference-6927979', 'Kraken USDC/USD reference'],
  ['/signals/usdc-depeg-0437', 'calculated USDC depeg signal'],
]);
let configuredBudget;
const configuredBridge = new Map();
const configuredVenueShifts = new Map();
const configuredWorkers = new Map();
const BRIDGE_CHAINS = {
  40285: { name: 'Hedera testnet', explorer: 'https://hashscan.io/testnet/transaction/' },
  40451: { name: 'Robinhood Chain testnet', explorer: 'https://explorer.testnet.chain.robinhood.com/tx/' },
  40161: { name: 'Sepolia', explorer: 'https://sepolia.etherscan.io/tx/' },
};

async function mirror(path, signal) {
  const timeout = AbortSignal.timeout(8000);
  const response = await fetch(`${MIRROR}/${path}`, { cache: 'no-store', redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error(`Hedera Mirror Node returned HTTP ${response.status}`);
  return response.json();
}

function fromMessage(row, decisionId, type, actor, payload, txUrl, scope = 'owner-vault') {
  const topic = row.topic_id;
  return {
    id: `hcs:${topic}:${row.sequence_number}:${type}`, decisionId, type, actor, payload, scope,
    at: new Date(Number(row.consensus_timestamp) * 1000).toISOString(), source: 'hedera-mirror-node', network: NETWORK,
    txUrl: txUrl ?? `${MIRROR}/topics/${topic}/messages/${row.sequence_number}`,
  };
}

function jsonMessage(row) {
  if (typeof row.message !== 'string' || row.message.length > 1400) return;
  try { return JSON.parse(Buffer.from(row.message, 'base64').toString('utf8')); } catch { return undefined; }
}

function changeDescription(proposal) {
  const bps = proposal.reduceBps ?? proposal.totalReductionBps;
  return Number.isSafeInteger(bps) && bps > 0 && bps <= 10000 ? `the ${bps / 100}% reduction` : 'the liquidity action';
}

export function agentEvent(row, proposals) {
  if (typeof row.message !== 'string' || row.message.length > 1400) return [];
  const message = readAgentMessage(row, COORDINATION);
  if (!message || !HASH.test(message.action)) return [];
  const expires = deskExpiryMillis(message.expiresAt);
  const published = Number(row.consensus_timestamp) * 1000;
  if (!Number.isFinite(expires) || !Number.isFinite(published) || published > expires) return [];
  const bound = message.decisionId !== undefined;
  if (bound && (typeof message.decisionId !== 'string' || !message.decisionId ||
      typeof message.candidate !== 'string' || !message.candidate ||
      !DECIMAL.test(message.nonce) || !HASH.test(message.calldataHash) ||
      !HASH.test(message.evidenceDigest) || !HASH.test(message.quant?.sha256) ||
      !/^[a-f0-9]{40}$/.test(message.quant?.commit))) return [];
  const decisionId = bound ? message.decisionId : message.action;
  if (message.type === 'PROPOSAL') {
    const event = fromMessage(row, decisionId, 'proposal', 'Analyst', { action: bound ? message.candidate : changeDescription(message) }, undefined, 'shared-hcs-topic');
    proposals.set(row.sequence_number, message);
    if (proposals.size > 256) proposals.delete(proposals.keys().next().value);
    return [event];
  }
  const proposal = proposals.get(message.proposalSequence);
  if (proposal?.action !== message.action || proposal.expiresAt !== message.expiresAt ||
      proposal.decisionId !== message.decisionId || !['APPROVE', 'VETO', 'ESCALATE'].includes(message.status)) return [];
  if (bound && (proposal.candidate !== message.candidate || proposal.nonce !== message.nonce ||
      proposal.calldataHash !== message.calldataHash || proposal.evidenceDigest !== message.evidenceDigest ||
      proposal.quant.version !== message.quant.version || proposal.quant.sha256 !== message.quant.sha256 ||
      proposal.quant.commit !== message.quant.commit)) return [];
  return [fromMessage(row, decisionId, 'risk.verdict', 'Risk Officer', {
    action: bound ? proposal.candidate : changeDescription(proposal), status: message.status, reason: message.reason,
  }, undefined, 'shared-hcs-topic')];
}

async function auditIdentity(query) {
  const [topic, account] = await Promise.all([query(`topics/${AUDIT.topic}`), query(`accounts/${AUDIT.executor}`)]);
  if (topic.submit_key?._type !== 'ECDSA_SECP256K1' || topic.submit_key.key !== account.key?.key) {
    throw new Error('Hedera audit key does not match the testnet executor');
  }
  return { key: PublicKey.fromStringECDSA(topic.submit_key.key), addresses: [account.evm_address?.toLowerCase(),
    `0x${BigInt(AUDIT.executor.split('.')[2]).toString(16).padStart(40, '0')}`] };
}

async function auditEvents(row, identity, query, vaultFilter) {
  const message = jsonMessage(row);
  if (!message || row.payer_account_id !== AUDIT.executor || message.signer !== AUDIT.executor || message.v !== 1 ||
      message.network !== NETWORK || !/^0\.0\.\d+$/.test(message.vault) || !DECIMAL.test(message.nonce) ||
      !HASH.test(message.evidenceHash) || !hasRecordSignature(message, identity.key)) return [];
  if (vaultFilter && message.vault !== vaultFilter) return [];
  const payload = message.payload ?? {};
  const id = `${AUDIT.topic}/${message.vault}/${message.nonce}/${message.evidenceHash}`;
  if (message.type === 'PROPOSAL' && Array.isArray(payload.candidates)) {
    const events = [fromMessage(row, id, 'proposal', 'Analyst', { action: 'liquidity reduction',
      task: `Proposal for vault ${message.vault} at nonce ${message.nonce}` })];
    events.push(...payload.candidates.flatMap((candidate, index) => {
      if (!Array.isArray(candidate)) return [];
      const [action, score] = candidate;
      if (typeof action !== 'string' || typeof score !== 'string' || !/^-?\d+$/.test(score)) return [];
      const event = fromMessage(row, id, 'score', 'Quant engine', { action, score: `${formatUnits(score, 6)} USDC vs hold`,
        fingerprint: payload.quant?.sha256 ?? null, commit: payload.quant?.commit ?? null });
      return [{ ...event, id: `${event.id}:${index}` }];
    }));
    return events;
  }
  if (message.type === 'RISK_VERDICT' && Array.isArray(payload.vetoes)) {
    const events = [];
    if (payload.selected && payload.vetoes.length === 0) {
      events.push(fromMessage(row, id, 'risk.verdict', 'Risk Officer', { action: payload.selected, reason: 'WITHIN_MANDATE', status: 'APPROVE' }));
    }
    events.push(...payload.vetoes.flatMap((veto, index) => {
      const { id: action, reason } = veto ?? {};
      if (typeof action !== 'string' || typeof reason !== 'string') return [];
      const event = fromMessage(row, id, 'risk.verdict', 'Risk Officer', { action, reason, status: 'VETO' });
      return [{ ...event, id: `${event.id}:${index}` }];
    }));
    return events;
  }
  if (message.type !== 'EXEC_RECEIPT' || payload.status !== 'SUCCESS' || typeof payload.txHash !== 'string' ||
      !/^0x[a-f0-9]{64}$/.test(payload.txHash) || !DECIMAL.test(payload.serial) || !DECIMAL.test(payload.units)) return [];
  const receipt = await query(`contracts/results/${payload.txHash}`);
  if (receipt.result !== 'SUCCESS' || receipt.contract_id !== message.vault || receipt.hash !== payload.txHash ||
      !identity.addresses.includes(receipt.from?.toLowerCase())) return [];
  return [fromMessage(row, id, 'position.changed', 'Executor', { serial: payload.serial, removed: payload.units, venue: 'SaucerSwap V2' },
    `https://hashscan.io/testnet/transaction/${receipt.hash}`)];
}

function topicReader(topic, prepare, changes) {
  let nextSequence = 1;
  let identity;
  return async (query) => {
    identity ??= await prepare(query);
    const page = await query(`topics/${topic}/messages?limit=100&order=asc&sequencenumber=gte:${nextSequence}`);
    const events = [];
    let cursor = nextSequence;
    for (const row of page.messages) {
      if (row.topic_id !== topic || !Number.isSafeInteger(row.sequence_number) || row.sequence_number < cursor ||
          !/^\d{10}\.\d{9}$/.test(row.consensus_timestamp)) continue;
      events.push(...await changes(row, identity, query));
      cursor = row.sequence_number + 1;
    }
    nextSequence = cursor;
    return events;
  };
}

function paymentReader(readBudget) {
  const seen = new Set();
  return async (query) => {
    const budget = await readBudget();
    if (!budget) return { events: [], budget: null };
    const events = [];
    for (const { transaction, resource, amount, decisionId, observation } of budget.payments) {
      if (seen.has(`x402:${transaction}`) || !/^0\.0\.\d+-\d{10}-\d{9}$/.test(transaction)) continue;
      const receipt = validateSignalTransfer(await query(`transactions/${transaction}`), {
        transaction, buyer: SIGNAL_BUYER, merchant: SIGNAL_MERCHANT, amount,
      });
      let label = DATA_LABELS.get(resource) ?? 'market data';
      if (/^\/signals\/usdc-window\/[a-f0-9]{64}$/.test(resource) &&
          observation?.product === 'hedera-usdc-benchmark-window-v1' && Number.isInteger(observation.count) &&
          /^\d+$/.test(observation.worstDivergenceBps) && ['WITHIN_BAND', 'DIVERGENT', 'EXPIRED'].includes(observation.withSignal)) {
        label = `USDC benchmark at payment · ${observation.count} trades · ${observation.worstDivergenceBps} bps worst gap · ${observation.withSignal.toLowerCase().replace('_', ' ')}`;
      }
      events.push({ id: `x402:${transaction}`, decisionId: /^desk:[a-f0-9]{64}$/.test(decisionId) ? decisionId : transaction, type: 'payment.settled', actor: 'Analyst', scope: 'owner-vault',
        at: new Date(Number(receipt.timestamp) * 1000).toISOString(), source: 'hedera-mirror-node', network: NETWORK,
        payload: { amount: formatUnits(amount, 8), asset: 'HBAR', resource: label },
        txUrl: `https://hashscan.io/testnet/transaction/${transaction}` });
    }
    for (const event of events) seen.add(event.id);
    return { events, budget: { limit: formatUnits(budget.limit, 8), settled: formatUnits(budget.settled, 8) } };
  };
}

function bridgeReader(readBridge) {
  let cursor = null;
  return async () => {
    const rows = await readBridge(cursor);
    const events = [];
    for (const { observed_at: at, status, payload } of rows) {
      const { sourceEid, destinationEid, sourceHash, destinationHash, amount } = payload;
      const source = BRIDGE_CHAINS[sourceEid];
      const destination = BRIDGE_CHAINS[destinationEid];
      const isDelivered = status === 'DELIVERED';
      const txHash = isDelivered ? destinationHash : sourceHash;
      if (!source || !destination || !/^0x[a-f0-9]{64}$/.test(sourceHash) || !/^0x[a-f0-9]{64}$/.test(txHash) ||
          !DECIMAL.test(amount)) continue;
      const id = `bridge:${sourceEid}:${sourceHash}`;
      events.push({ id: `${id}:${status}`, decisionId: id, type: 'venue.transfer', actor: 'Executor', scope: 'owner-vault',
        at: new Date(at).toISOString(), source: 'bridge-settlement-journal', network: isDelivered ? destination.name : source.name,
        payload: { amount, asset: 'base units', venue: destination.name, from: source.name, status },
        txUrl: (isDelivered ? destination : source).explorer + txHash });
    }
    cursor = rows.at(-1)?.sequence ?? cursor;
    return events;
  };
}

function venueShiftReader(readShifts) {
  let cursor = null;
  return async () => {
    const rows = await readShifts(cursor);
    const events = [];
    for (const { observed_at: at, payload: { sourceTx, destinationTx, exposure, tokenId } } of rows) {
      if (![sourceTx, destinationTx].every((hash) => /^0x[a-f0-9]{64}$/.test(hash)) ||
          !DECIMAL.test(exposure) || !DECIMAL.test(tokenId)) continue;
      const id = `venue-shift:${destinationTx}`;
      events.push({ id, decisionId: id, type: 'venue.transfer', actor: 'Executor', scope: 'owner-vault', at: at.toISOString(),
        source: 'venue-settlement-journal', network: BRIDGE_CHAINS[40451].name,
        payload: { status: 'SETTLED', from: 'SaucerSwap V2', venue: 'Uniswap V4', amount: formatUnits(exposure, 6), asset: 'USD', tokenId },
        sourceTxUrl: BRIDGE_CHAINS[40285].explorer + sourceTx, txUrl: BRIDGE_CHAINS[40451].explorer + destinationTx });
    }
    cursor = rows.at(-1)?.sequence ?? cursor;
    return events;
  };
}

function workerReader(readWorkers, owner) {
  let known = new Set();
  return async () => {
    const rows = await readWorkers();
    const frames = rows.flatMap(({ id, actor, decision_id: decisionId, source, task, started_at: started,
      ended_at: ended, outcome }) => {
      const context = { actor, decisionId, source: 'worker-activity-journal', scope: owner ? 'owner-vault' : 'shared-worker-journal',
        network: source === 'hedera-testnet' ? NETWORK : 'local-replay' };
      const opened = { ...context, id: `worker:${id}:start`, at: started.toISOString(), type: 'agent.started', payload: { task, job: id } };
      if (!ended) return [opened];
      return [opened, { ...context, id: `worker:${id}:done`, at: ended.toISOString(), type: 'agent.completed',
        payload: { task, job: id, outcome } }];
    });
    const events = frames.filter(({ id }) => !known.has(id));
    known = new Set(frames.map(({ id }) => id));
    return events;
  };
}

export function hederaActivity({ query = mirror, readBudget, readBridge, readShifts, readWorkers, owner, vault, includeShared = !owner, readVaultOwner = readActivityVaultOwner } = {}) {
  const proposals = new Map();
  const coordination = topicReader(COORDINATION.topic, async (get) => {
    await verifyConnection(COORDINATION, get);
    return true;
  }, (row) => agentEvent(row, proposals));
  const audit = topicReader(AUDIT.topic, auditIdentity, (row, identity, query) => auditEvents(row, identity, query, vault));
  const paymentOwner = process.env.MAKERMIND_X402_OWNER ?? inventory.owner;
  if (!readBudget && process.env.MAKERMIND_X402_DATABASE_URL && (!owner || owner === paymentOwner)) {
    configuredBudget ??= openSignalBudgetReader(process.env.MAKERMIND_X402_DATABASE_URL, SIGNAL_BUYER, SIGNAL_MERCHANT);
    readBudget = configuredBudget;
  }
  const payments = readBudget && (!owner || owner === paymentOwner) ? paymentReader(readBudget) : null;
  const activityOwner = owner ?? process.env.MAKERMIND_BRIDGE_ACTIVITY_OWNER ?? inventory.owner;
  if (!readBridge && process.env.MAKERMIND_BRIDGE_ACTIVITY_DATABASE_URL) {
    if (!configuredBridge.has(activityOwner)) configuredBridge.set(activityOwner,
      openBridgeActivityReader(process.env.MAKERMIND_BRIDGE_ACTIVITY_DATABASE_URL, activityOwner));
    readBridge = configuredBridge.get(activityOwner);
  }
  const transfers = readBridge ? bridgeReader(readBridge) : null;
  if (!readShifts && process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL) {
    if (!configuredVenueShifts.has(activityOwner)) configuredVenueShifts.set(activityOwner,
      openVenueShiftActivityReader(process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL, activityOwner));
    readShifts = configuredVenueShifts.get(activityOwner);
  }
  const shifts = readShifts ? venueShiftReader(readShifts) : null;
  if (!readWorkers && process.env.MAKERMIND_WORKER_ACTIVITY_DATABASE_URL) {
    const workerOwner = owner ?? inventory.owner;
    if (!configuredWorkers.has(workerOwner)) configuredWorkers.set(workerOwner,
      openWorkerActivityReader(process.env.MAKERMIND_WORKER_ACTIVITY_DATABASE_URL, workerOwner));
    readWorkers = configuredWorkers.get(workerOwner);
  }
  const workerEvents = readWorkers ? workerReader(readWorkers, owner) : null;
  const ranges = rangeActivity(vault ?? undefined);
  const hedge = hedgeActivity();
  let vaultOwner;
  const attachOwner = (result, sourceOwner) => (result.value ?? []).map((event) => ({ ...event, owner: sourceOwner }));
  return async (signal) => {
    const get = (path) => query(path, signal);
    const verifyScope = owner && vault
      ? Promise.resolve(vaultOwner ?? readVaultOwner(vault, get, signal)).then((actual) => {
        vaultOwner = actual;
        return actual === owner;
      })
      : Promise.resolve(!owner);
    const verifiedVault = (reader) => verifyScope.then((matches) => matches ? reader(get) : []);
    const [agents, trail, spend, bridge, venueShift, workers, positions, exposure] = await Promise.allSettled([
      includeShared ? coordination(get) : undefined, verifiedVault(audit), payments?.(get), transfers?.(), shifts?.(),
      workerEvents?.(), verifiedVault(ranges), hedge(get, signal),
    ]);
    const state = (result) => result.status === 'fulfilled' ? 'polling' : 'retrying';
    const observedAt = new Date().toISOString();
    const scopedOwner = owner ?? inventory.owner;
    const events = [
      ...(agents.value ?? []), ...(trail.value ?? []).map((event) => ({ ...event, owner: vaultOwner, vault })),
      ...(spend.value?.events ?? []).map((event) => ({ ...event, owner: paymentOwner })),
      ...attachOwner(bridge, activityOwner), ...attachOwner(venueShift, activityOwner),
      ...attachOwner(workers, owner ?? inventory.owner), ...attachOwner(positions, vaultOwner),
      ...(exposure.value ?? []),
    ];
    // The public HCS topic is append-only and includes every MakerMind owner. A
    // dashboard request for one owner must not receive another owner's events.
    // Shared coordination/worker records are suppressed unless explicitly asked
    // for; owner-scoped audit and ledger records carry the owner's vault filter.
    const visible = events.filter((event) => {
      if (owner && event.owner !== owner) return false;
      if (owner && vault && event.vault && event.vault !== vault) return false;
      if (!includeShared && (event.scope === 'shared-hcs-topic' || event.scope === 'shared-worker-journal')) return false;
      return true;
    });
    return { events: visible.sort((a, b) => a.at.localeCompare(b.at)), budget: spend.value?.budget ?? null,
      owner: scopedOwner, vault: vault ?? null, network: NETWORK, observedAt,
      producers: { agents: state(agents), trail: state(trail), x402: payments ? state(spend) : 'pending',
        bridge: transfers ? state(bridge) : 'pending', workers: workerEvents ? state(workers) : 'pending',
        'venue shifts': shifts ? state(venueShift) : 'pending',
        range: state(positions), hedge: exposure.status === 'fulfilled' ? 'verified' : 'retrying' } };
  };
}
