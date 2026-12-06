export const short = (value, length = 10) => typeof value === 'string' && value.length > length ? `${value.slice(0, length)}…` : value ?? '—';
export const time = (value) => {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? `${new Date(parsed).toISOString().slice(0, 19).replace('T', ' ')} UTC` : '—';
};
export const pct = (value) => typeof value === 'number' ? `${(value * 100).toFixed(0)}%` : '—';
// `proves` says what the record shows before the reader leaves the page for the explorer.
export function ProofLink({ href, children, proves }) {
  const link = <a href={href} target="_blank" rel="noreferrer">{children}<span aria-hidden="true"> ↗</span></a>;
  if (!proves) return link;
  return <span className="proof">{link}<span role="tooltip" className="proof-tip"><b>What this proves</b>{proves}</span></span>;
}

export function StateBadge({ tone = '', children }) {
  return <span className={`decision-badge ${tone}`}>{children}</span>;
}

// Plain-language definitions shown on hover or focus, so the page stays short.
export const GLOSSARY = {
  hcs: 'Hedera Consensus Service: a public, timestamped message log. Each agent posts its proposal or verdict there, so the order of decisions cannot be rewritten later.',
  hcs10: 'HCS-10 is the Hedera standard that lets agents register an identity and message each other over the Consensus Service.',
  escalate: 'ESCALATE means the agents declined to act on their own and handed the decision to the owner. No funds moved. This is the guardrail working, not a failure.',
  hold: 'HOLD means the agents compared the alternatives and chose to leave the position as it is. No transaction was needed.',
  veto: 'VETO means the Risk Officer blocked the proposal. A veto cannot be overridden by the other agents.',
  bps: 'Basis points. 100 bps is 1%.',
  divergence: 'How far the pool price is from an independent reference price. A wide gap means the pool price may not be trustworthy, so the desk does not trade on it.',
  benchmark: 'The test tokens have no market of their own, so the desk maps them to a real price feed (Kraken USDC/USD). A mapped benchmark is enough to decide, never to execute.',
  withdrawOnly: 'The vault has stopped accepting agent actions. Only the owner can move funds, and only to withdraw them.',
  heartbeat: 'A scheduled on-chain check-in that keeps the agents’ permission alive. If it stops, the vault falls back to withdraw-only.',
  mandate: 'A standing mandate is the owner’s signed, on-chain limit on what the agents may do without asking: maximum size, how often, and until when.',
  nonce: 'A one-time counter. Each approval can be used for exactly one transaction and cannot be replayed.',
  digest: 'A fingerprint (hash) of the exact market inputs or action terms. If anything changed after the agents decided, the fingerprint no longer matches and the action is refused.',
  executor: 'The only agent that can submit a transaction. It can only run the exact terms the owner approved and cannot send funds anywhere but the owner’s vault.',
  gate: 'A fixed rule check written in code, not a model. An AI model cannot override it.',
  quant: 'Deterministic scoring code that prices each alternative against simply holding, after costs.',
  liquidity: 'Uniswap-style liquidity units: the size of the position inside its price range, not a token amount.',
  inRange: 'The pool price is inside the position’s price range, so the position is earning fees.',
};

export function Term({ k, children, side = '' }) {
  // The definition is drawn by CSS from data-tip, so it never becomes part of the sentence it annotates.
  const tip = GLOSSARY[k] ?? k;
  return <span className={`mm-term ${side}`} tabIndex={0} data-tip={tip} aria-description={tip}>{children}</span>;
}

// Internal reason codes, in the words an owner would use.
const CODES = {
  MARK_DIVERGENCE: 'the pool price is too far from the reference price',
  REFERENCE_UNAVAILABLE: 'no fresh reference price is available',
  AFTER_HOURS_REFERENCE_UNAVAILABLE: 'no after-hours reference price is available',
  STALE_REFERENCE: 'the reference price is too old',
  REFERENCE_AGE: 'the reference price is too old',
  MARK_AGE: 'the price reading is too old',
  QUOTE_AGE: 'the quote is too old',
  QUOTE_IMPACT: 'the trade would move the price too much',
  POOL_DEPTH: 'the pool is too shallow for this size',
  HEARTBEAT_INACTIVE: 'the vault heartbeat is not active, so the agents may not act',
  MANDATE_INACTIVE: 'the owner’s mandate is not active',
  MANDATE_SIZE_LIMIT: 'the size is above the owner’s limit',
  ASSET_HALTED: 'trading in the asset is halted',
  HOLD_WINS_AFTER_COSTS: 'holding scores better after costs',
  COST_EXCEEDS_EXPECTED_GAIN: 'the cost is higher than the expected gain',
  COST_EXCEEDS_RISK_REDUCTION: 'the cost is higher than the risk it removes',
  OWNER_APPROVAL_REQUIRED: 'the owner must approve the exact terms',
  REFERENCE_READ_ONLY: 'the reference price supports a decision but not an execution',
  MAPPED_TEST_TOKEN_BENCHMARK: 'the price comes from a mapped benchmark for test tokens',
  WITHIN_BAND: 'the position is inside its target band',
  EXPOSURE_LIMIT: 'the shared exposure budget is full',
};
const isCode = (value) => typeof value === 'string' && /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(value);
export function plainCode(value) {
  if (!isCode(value)) return value;
  return CODES[value] ?? value.toLowerCase().replaceAll('_', ' ');
}

// A code shown as words, with the code itself kept beside it for anyone matching logs.
export function Reason({ code, fallback = '—' }) {
  if (code == null || code === '') return fallback;
  if (!isCode(code)) return code;
  const text = plainCode(code);
  return <>{text.charAt(0).toUpperCase() + text.slice(1)} <code className="reason-code" title="Internal reason code">{code}</code></>;
}

const RISK_CODES = {
  RISK_POLICY_BREACH: (detail) => `The reviewer judged ${chance(detail.breach)} that this action would break or come close to a policy limit, so it was blocked.`,
  RISK_EVIDENCE_MISMATCH: (detail) => `The reviewer could not match the proposal to the recorded market evidence (${chance(detail.match, 'match')}), so it was blocked.`,
  RISK_OFFICER_VETO: () => 'The reviewer vetoed the proposal after reading the same evidence.',
  RISK_SAFETY_CONFLICT: (detail) => `The reviewer rated execution safety at ${percent(detail.safe) ?? 'below the bar'}, under the 50% bar, so the decision went to the owner.`,
};
const percent = (value) => Number.isFinite(Number(value)) && value !== undefined ? `${(Number(value) * 100).toFixed(0)}%` : null;
const chance = (value, noun = 'chance') => percent(value) ? `a ${percent(value)} ${noun}` : `a high ${noun}`;

// The Risk Officer's reason is a compact log line (code; decision; candidate; evidence hash; reference; quote; limit).
// Show the sentence; keep the log line available on hover.
export function plainRiskReason(raw) {
  if (typeof raw !== 'string') return { text: raw ?? null, raw: null };
  const code = raw.match(/^(RISK_[A-Z_]+)/)?.[1];
  if (!code || !RISK_CODES[code]) return { text: raw, raw: null };
  const head = raw.split(';')[0];
  const detail = Object.fromEntries([...head.matchAll(/\b(breach|match|safe)\s+([\d.]+)/g)].map(([, key, value]) => [key, value]));
  const gate = raw.match(/;\s*gate\s+([A-Z_]+)/)?.[1];
  return { text: RISK_CODES[code](detail) + (gate ? ` Rule that applied: ${plainCode(gate)}.` : ''), raw };
}

export function RiskReason({ raw }) {
  const reason = plainRiskReason(raw);
  if (!reason.raw) return reason.text ?? '—';
  return <>{reason.text} <span className="mm-term raw" tabIndex={0} data-tip={reason.raw} aria-description={reason.raw}>log line</span></>;
}
