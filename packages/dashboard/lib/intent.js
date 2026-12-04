// Owner rules in plain words. One function turns a phrase into a change to the guardrail or the
// approval mode, so onboarding and the desk chat understand exactly the same things.
import { ACTION_LABELS, GUARDRAILS } from './desk-engine.js';

export const EXAMPLE_RULES = [
  'Keep the stock token between 40% and 60%',
  'Max 30% per action',
  'At most 50% on one venue',
  'Ask me before hedges',
  'Ask me before moving between venues',
  'Data budget 0.1 HBAR',
];

const pct = (value) => `${Math.round(value * 100)}%`;
const ACTION_WORDS = { hedge: /hedg/, shift: /mov|bridge|venue|shift/, reduce: /withdraw|reduc|exit|pull/, resize: /resiz|widen|narrow|range/, recentre: /recent|recenter/, redeploy: /redeploy|deploy/ };

/** Returns { guardrail, approval, reply } when the phrase is a rule, or null when it is not. */
export function applyRule(raw, guardrail, approval) {
  const text = raw.toLowerCase();
  const number = (pattern) => { const match = text.match(pattern); return match ? Number(match[1]) : null; };
  const done = (reply, next = {}) => ({ guardrail: next.guardrail ?? guardrail, approval: next.approval ?? approval, reply });
  const custom = (change) => ({ guardrail: { ...guardrail, label: 'Custom', ...change } });

  const preset = Object.keys(GUARDRAILS).find((id) => text.includes(id));
  if (preset) { const next = GUARDRAILS[preset];
    return done(`Guardrail set to ${next.label}: stock share ${pct(next.baseBand[0])}–${pct(next.baseBand[1])}, at most ${pct(next.maxVenueShare)} on one venue, at most ${pct(next.maxActionShare)} in one action.`, { guardrail: { ...next } }); }
  const asking = /\bask|confirm|approval for/.test(text);
  if (/every|always ask|manual|each/.test(text) && asking) return done('I will ask you before every action.', { approval: { mode: 'manual', ask: [] } });
  if (asking) {
    const picked = Object.entries(ACTION_WORDS).filter(([, pattern]) => pattern.test(text)).map(([id]) => id);
    if (picked.length) return done(`I will ask before: ${picked.map((id) => ACTION_LABELS[id].toLowerCase()).join(', ')}. Everything else inside the guardrail runs on its own.`,
      { approval: { mode: 'selected', ask: [...new Set([...(approval.mode === 'selected' ? approval.ask : []), ...picked])] } });
  }
  if (/per action|one action|single action/.test(text) && number(/(\d+)\s*%/) != null) { const value = number(/(\d+)\s*%/) / 100;
    return done(`At most ${pct(value)} of the position in one action.`, custom({ maxActionShare: value })); }
  const band = text.match(/(\d+)\s*%?\s*(?:-|–|to|and)\s*(\d+)\s*%/);
  if (band && Number(band[1]) < Number(band[2])) return done(`Stock-token share kept between ${band[1]}% and ${band[2]}%.`, custom({ baseBand: [Number(band[1]) / 100, Number(band[2]) / 100] }));
  if (/venue/.test(text) && number(/(\d+)\s*%/) != null) { const value = number(/(\d+)\s*%/) / 100;
    return done(`At most ${pct(value)} on any one venue.`, custom({ maxVenueShare: value })); }
  if (/budget|hbar/.test(text) && number(/(\d+(?:\.\d+)?)/) != null) { const value = number(/(\d+(?:\.\d+)?)/);
    return done(`Data budget set to ${value} HBAR.`, custom({ dataBudget: value })); }
  if (/auto/.test(text)) return done('Auto-approve is on. Anything inside the guardrail runs without asking.', { approval: { mode: 'auto', ask: [] } });
  return null;
}

/** What the desk will enforce, as short lines for display. */
export function describeRules(guardrail, approval) {
  return [
    `Stock-token share ${pct(guardrail.baseBand[0])}–${pct(guardrail.baseBand[1])}`,
    `At most ${pct(guardrail.maxVenueShare)} on one venue`,
    `At most ${pct(guardrail.maxActionShare)} in one action`,
    `Data budget ${guardrail.dataBudget} HBAR`,
    approval.mode === 'auto' ? 'Approvals: automatic inside the guardrail' : approval.mode === 'manual' ? 'Approvals: ask every time'
      : `Approvals: ask before ${approval.ask.map((id) => ACTION_LABELS[id].toLowerCase()).join(', ')}`,
  ];
}

const KEY = 'makermind.setup.v1';
export const saveSetup = (setup) => { try { window.localStorage.setItem(KEY, JSON.stringify(setup)); } catch { /* private mode */ } };
export const loadSetup = () => { try { return JSON.parse(window.localStorage.getItem(KEY) ?? 'null'); } catch { return null; } };
