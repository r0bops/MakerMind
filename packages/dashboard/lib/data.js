import { Interface, ZeroAddress } from 'ethers';
import market from '../../decision/fixtures/hedera-depeg-market-run.json';
import desk from '../../decision/fixtures/hedera-depeg-desk-run.json';
import hedge from '../../decision/fixtures/hedera-spot-hedge-run.json';
import equity from '../../decision/fixtures/hedera-inventory-run.json.result.json';
import kraken from '../../decision/fixtures/usdc-depeg-kraken-2023-03.json';
import warnings from '../../decision/fixtures/usdc-depeg-warnings-2023-03.json';

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const RPC = 'https://testnet.hashio.io/api';
const assetAddress = (id) => '0x' + BigInt(id.split('.')[2]).toString(16).padStart(40, '0');
const accountPattern = /^0\.0\.\d+$/;
const addressPattern = /^0x[\da-f]{40}$/i;
const ABI = new Interface([
  'function owner() view returns(address)',
  'function executor() view returns(address)',
  'function token0() view returns(address)',
  'function token1() view returns(address)',
  'function withdrawOnly() view returns(bool)',
  'function balanceOf(address) view returns(uint256)',
  'function positions(uint256) view returns(address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)',
  'function mandate() view returns(bool autoReduce,bool autoRangeChange,uint16 maxReductionBps,int24 tickFloor,int24 tickCeiling,uint256 maxHbarFee,uint32 maxActionsPerDay,uint64 expiry)',
  'function mandateDay() view returns(uint256)',
  'function mandateActionsToday() view returns(uint32)',
  'function heartbeatDeadline() view returns(uint256)',
]);
const TESTNET = 'hedera:testnet';
const verified = [...kraken.points, ...warnings.points];
const holding = [
  { name: 'Holding', value: 54.233341, tone: 'hold' },
  { name: 'Staged exits', value: 53.610315, tone: 'desk' },
  { name: 'Static range', value: 53.062651, tone: 'static' },
];

export const preview = {
  network: TESTNET, defaultVault: desk.vault, pool: market.poolId, owner: desk.owner, position: desk.position.serial,
  mark: hedge.plan.price.reference.priceBaseUnits, markAt: hedge.plan.price.reference.observedAt * 1000,
  chart: market.prices.map((row) => ({
    ...row,
    at: Number(BigInt(verified.find((point) => point.tradeId === row.tradeId).tradeAtUnixNs) / 1000000n),
    warning: desk.exits.some((step) => step.observation.tradeId === row.tradeId),
  })),
  holding,
  assets: [{ id: market.base, symbol: 'mmrUSDC', decimals: 6, balance: hedge.settled.portfolio[0] },
    { id: market.quote, symbol: 'mmrUSD', decimals: 6, balance: hedge.settled.portfolio[1] }],
  hedge: { hash: hedge.settled.swapHash, prev: hedge.plan.decision.beforeBps, after: hedge.settled.markBaseBps },
};

const configuredVault = () => process.env.MAKERMIND_DASHBOARD_VAULT_ID || preview.defaultVault;

export function fallbackVault(requested = null) {
  const vault = requested || configuredVault();
  const recorded = vault === preview.defaultVault;
  return { vault, owner: recorded ? preview.owner : null, ownerAddress: null, live: false,
    assets: recorded ? preview.assets : preview.assets.map((asset) => ({ ...asset, balance: null })),
    liquidity: recorded ? '0' : null, executor: null, withdrawOnly: null, block: null, fetchedAt: null };
}

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000), cache: 'no-store' });
  if (!response.ok) throw new Error('Upstream testnet API returned ' + response.status);
  return response.json();
}
const mirror = (path) => request(MIRROR + '/' + path);

async function rpc(method, params = []) {
  const result = await request(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (result.error) throw new Error(result.error.message);
  return result.result;
}

const call = async (contract, name, args, block) => ABI.decodeFunctionResult(name, await rpc('eth_call', [{
  to: contract, data: ABI.encodeFunctionData(name, args),
}, block]));

export async function readVault(requestedVault = null) {
  const requested = requestedVault || configuredVault();
  if (!accountPattern.test(requested) && !addressPattern.test(requested)) throw new Error('Invalid testnet vault configuration');
  const contract = await mirror('contracts/' + requested);
  const vault = accountPattern.test(requested) ? requested : contract.contract_id;
  if (!accountPattern.test(vault) || (addressPattern.test(requested) && contract.evm_address?.toLowerCase() !== requested.toLowerCase())) throw new Error('Unexpected testnet vault.');
  const to = contract.evm_address;
  if (!addressPattern.test(to)) throw new Error('Invalid testnet vault address');
  const [chain, block] = await Promise.all([rpc('eth_chainId'), rpc('eth_blockNumber')]);
  if (chain !== '0x128') throw new Error('The dashboard requires Hedera testnet');
  const [[ownerAddress], [executor], [withdrawOnly], [first], [second]] = await Promise.all(
    ['owner', 'executor', 'withdrawOnly', 'token0', 'token1'].map((method) => call(to, method, [], block)),
  );
  const supportedPair = preview.assets.every(({ id }, index) => assetAddress(id) === [first, second][index].toLowerCase());
  const optional = async (method) => { try { return await call(to, method, [], block); } catch { return null; } };
  const [mandate, mandateDay, mandateActionsToday, heartbeatDeadline] = await Promise.all(
    ['mandate', 'mandateDay', 'mandateActionsToday', 'heartbeatDeadline'].map(optional),
  );
  const mandateValue = mandate ? {
    autoReduce: mandate[0], autoRangeChange: mandate[1], maxReductionBps: Number(mandate[2]),
    tickFloor: Number(mandate[3]), tickCeiling: Number(mandate[4]), maxHbarFee: String(mandate[5]),
    maxActionsPerDay: Number(mandate[6]), expiry: Number(mandate[7]),
  } : null;
  const now = Math.floor(Date.now() / 1000);
  const mandateStatus = mandateValue == null ? 'not-readable'
    : mandateValue.expiry <= now ? 'expired'
      : Number(mandateValue.maxActionsPerDay) === 0 ? 'inactive' : 'active';
  const [owner, assets, position] = await Promise.all([
    mirror('accounts/' + ownerAddress),
    Promise.all(preview.assets.map(async ({ id, symbol, decimals }) => ({
      id, symbol, decimals, address: assetAddress(id),
      balance: supportedPair ? String((await call(assetAddress(id), 'balanceOf', [to], block))[0]) : null,
    }))),
    supportedPair && vault === preview.defaultVault ? call(assetAddress(desk.position.manager), 'positions', [preview.position], block) : null,
  ]);
  return { live: true, network: TESTNET, vault, address: to, block: String(BigInt(block)), assets, owner: owner.account, ownerAddress,
    supportedPair, note: supportedPair ? null : 'This vault uses a different token pair; the replay balances and position are not applied.',
    liquidity: position ? String(position[5]) : null, executor: executor === ZeroAddress ? null : executor, withdrawOnly, fetchedAt: Date.now(),
    capabilities: { deposit: true, pause: true, withdraw: true, reductions: Boolean(mandateValue?.autoReduce),
      rangeChanges: Boolean(mandateValue?.autoRangeChange), mandateReadback: mandateValue != null },
    mandate: mandateValue, mandateStatus, mandateDay: mandateDay ? String(BigInt(mandateDay[0])) : null,
    mandateActionsToday: mandateActionsToday ? Number(mandateActionsToday[0]) : null,
    heartbeatDeadline: heartbeatDeadline ? Number(heartbeatDeadline[0]) : null };
}

function explorer(hash, network = 'testnet') {
  return 'https://hashscan.io/' + network + '/transaction/' + hash;
}
function topicEvidence(topic, sequence) {
  return 'https://testnet.mirrornode.hedera.com/api/v1/topics/' + topic + '/messages/' + sequence;
}
async function message(topic, seq, expectedPayer) {
  const item = await request(topicEvidence(topic, seq));
  if (item.topic_id !== topic || String(item.sequence_number) !== String(seq) ||
      (expectedPayer && item.payer_account_id !== expectedPayer)) throw new Error('Decision message provenance differs');
  return JSON.parse(Buffer.from(item.message, 'base64').toString('utf8'));
}

export const previewTrail = desk.exits.map((step, i) => ({
  id: String(step.plan.nonce), name: i ? 'Exit remaining liquidity' : 'Reduce liquidity by 30%',
  market: 'Mock USDC / USD', at: step.result.timestamp, status: 'Approved', details: null, verified: false, hash: step.result.hash,
  receipt: explorer(step.result.hash),
  links: { proposal: topicEvidence(step.plan.coordination.topic, step.analyst.sequence),
    verdict: topicEvidence(step.plan.coordination.topic, step.risk.sequence) },
}));

export async function readDecisionTrail() {
  return Promise.all([
    ...desk.exits.map(async (step, i) => {
      const { topic, risk, analyst } = step.plan.coordination;
      const [item, verdict] = await Promise.all([message(topic, step.analyst.sequence, analyst), message(topic, step.risk.sequence, risk)]);
      const proposal = JSON.parse(item.data);
      const decision = JSON.parse(verdict.data);
      if (proposal.type !== 'PROPOSAL' || decision.type !== 'RISK_VERDICT' || proposal.action !== decision.action ||
          decision.proposalSequence !== step.analyst.sequence) throw new Error('HCS decision does not match its proposal');
      return { ...previewTrail[i], verified: true, status: decision.status === 'APPROVE' ? 'Approved' : decision.status,
        details: 'In-range exit at tick ' + step.tick + ' · ' + step.result.remaining + ' units remaining',
        alternatives: [], ownerApproval: explorer(step.result.approvalHash) };
    }),
    (async () => {
      const [proposal, verdict] = await Promise.all([
        message(equity.topic, equity.sequences[0], equity.context.signer),
        message(equity.topic, equity.sequences[1], equity.context.signer),
      ]);
      if (proposal.type !== 'PROPOSAL' || verdict.type !== 'RISK_VERDICT') throw new Error('Unexpected stock decision audit entries');
      const vetoes = verdict.payload.vetoes;
      const alternatives = proposal.payload.candidates.map(([id, versusHold]) => ({
        id, versusHold, outcome: vetoes.find((entry) => entry.id === id)?.reason ?? (id === verdict.payload.selected ? 'Selected' : 'Scored'),
      }));
      return { id: 'stock-' + equity.context.nonce, name: 'Reduce liquidity by 60%', market: 'USDC / tSTOCK',
        status: 'Approved with veto', details: 'The Risk Officer rejected the 90% alternative at the mandate limit.',
        alternatives, verified: true, hash: equity.txHash, receipt: explorer(equity.txHash),
        links: { proposal: topicEvidence(equity.topic, equity.sequences[0]), verdict: topicEvidence(equity.topic, equity.sequences[1]) } };
    })(),
  ]);
}

export async function lookupReceipt(id) {
  const hash = /^0x[\da-f]{64}$/i.test(id);
  const native = /^(0\.0\.\d+)[@-](\d{10})[.-](\d{9})$/.exec(id);
  if (!hash && !native) return null;
  const canonicalId = hash ? id.toLowerCase() : native.slice(1).join('-');
  const target = hash ? MIRROR + '/contracts/results/' + canonicalId : MIRROR + '/transactions/' + canonicalId;
  const response = await fetch(target, { signal: AbortSignal.timeout(10000), cache: 'no-store' });
  if (response.status === 404) return { status: 'pending' };
  if (!response.ok) throw new Error('Receipt lookup is unavailable');
  const responseBody = await response.json();
  const result = hash ? responseBody : responseBody.transactions.find((tx) => tx.transaction_id === canonicalId);
  if (!result) return { status: 'pending' };
  return { status: result.result === 'SUCCESS' ? 'success' : 'failed', result: result.result,
    link: explorer(hash ? result.hash : canonicalId) };
}
