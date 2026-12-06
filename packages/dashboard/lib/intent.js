// Owner rules in plain words. One function turns a phrase into a change to the guardrail or the
// approval mode, so onboarding and the desk chat understand exactly the same things.
import { ACTION_LABELS, GUARDRAILS, VENUES, venueCap, venueFloor } from './desk-engine.js';

export const EXAMPLE_RULES = [
  'Keep the asset between 40% and 60%',
  'Max 30% per action',
  'At most 50% on one venue',
  'Ask me before hedges',
  'Ask me before moving between venues',
  'Data budget 0.1 HBAR',
];

const pct = (value) => `${Math.round(value * 100)}%`;
const ACTION_WORDS = { hedge: /hedg/, shift: /mov|bridge|venue|shift/, reduce: /withdraw|reduc|exit|pull/, resize: /resiz|widen|narrow|range/, recentre: /recent|recenter/, redeploy: /redeploy|deploy/ };

const ASKING = /\bask|confirm|approv|check with me|run it by me|let me know|tell me|notify|my (ok|okay|permission|say|sign.?off)|permission|sign.?off|consult/;
const NEVER = /\b(never|don'?t|do not|no|stop|avoid)\b/;
// Keeps the side the owner named and moves the other one if the band would otherwise be empty.
function fit(low, high, named) {
  const round = (value) => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
  if (named === 'low') { low = Math.min(low, 0.95); return [round(low), round(Math.max(high, low + 0.05))]; }
  high = Math.max(high, 0.05); return [round(Math.min(low, high - 0.05)), round(high)];
}

// One clause, one change. Returns { guardrail, approval, reply } or null.
function matchOne(text, guardrail, approval) {
  const number = (pattern) => { const match = text.match(pattern); return match ? Number(match[1]) : null; };
  const done = (reply, next = {}) => ({ guardrail: next.guardrail ?? guardrail, approval: next.approval ?? approval, reply });
  const custom = (change) => ({ guardrail: { ...guardrail, label: 'Custom', ...change } });
  const share = number(/(\d+(?:\.\d+)?)\s*%/);
  const actions = Object.entries(ACTION_WORDS).filter(([, pattern]) => pattern.test(text)).map(([id]) => id);
  const askFor = (picked) => done(`I will ask before: ${picked.map((id) => ACTION_LABELS[id].toLowerCase()).join(', ')}. Everything else inside the guardrail runs on its own.`,
    { approval: { mode: 'selected', ask: [...new Set([...(approval.mode === 'selected' ? approval.ask : []), ...picked])] } });

  if (/\bauto|without asking|don'?t ask|no need to ask|on (its|your) own/.test(text)) return done('Auto-approve is on. Anything inside the guardrail runs without asking.', { approval: { mode: 'auto', ask: [] } });
  const venueTalk = /venue|exchange|\bdex\b|one place|one chain|saucerswap|uniswap|robinhood/.test(text);
  const presetWords = { conservative: /conservative|cautious|careful|\bsafe|low.?risk|risk.?averse|nervous|worried|protect/, active: /\bactive\b|aggressive|maximi[sz]e|high.?risk|risk.?on|chase/, balanced: /balanced|middle|moderate/ };
  const preset = share == null && !venueTalk && !ASKING.test(text) && Object.keys(GUARDRAILS).find((id) => presetWords[id]?.test(text));
  if (preset) { const next = GUARDRAILS[preset];
    return done(`Guardrail set to ${next.label}: asset share ${pct(next.baseBand[0])}–${pct(next.baseBand[1])}, at most ${pct(next.maxVenueShare)} on one venue, at most ${pct(next.maxActionShare)} in one action.`, { guardrail: { ...next } }); }

  if (ASKING.test(text)) {
    if (/every|always|manual|each|anything|everything|any (action|move|trade)|all (actions|moves|trades)/.test(text) && (!actions.length || /anything|everything/.test(text) && !/before (you )?(hedg|mov|withdraw|pull|resiz|recent|redeploy)/.test(text))) return done('I will ask you before every action.', { approval: { mode: 'manual', ask: [] } });
    if (actions.length) return askFor(actions);
  }
  if (/per (action|trade|move|step)|(one|single|each|any) (action|trade|move|step)|at once|at a time|in one go/.test(text) && share != null) {
    return done(`At most ${pct(share / 100)} of the position in one action.`, custom({ maxActionShare: Math.min(1, Math.max(0.1, share / 100)) })); }
  const band = text.match(/(\d+)\s*%?\s*(?:-|–|to|and)\s*(\d+)\s*%/);
  if (band && Number(band[1]) < Number(band[2])) return done(`Asset share kept between ${band[1]}% and ${band[2]}%.`, custom({ baseBand: [Number(band[1]) / 100, Number(band[2]) / 100] }));
  const named = VENUES.find((venue) => text.includes(venue.id) || text.includes(venue.name.toLowerCase()));
  if (named && !(ASKING.test(text) && actions.length)) {
    const setVenue = (key, value, reply) => done(reply, custom({ [key]: { ...guardrail[key], [named.id]: value } }));
    if (share != null && /at least|minimum|no less than|not less than|always keep|keep at least/.test(text)) return setVenue('venueMin', Math.min(1, share / 100), `At least ${pct(Math.min(1, share / 100))} stays on ${named.name}.`);
    if (share != null) return setVenue('venueMax', Math.min(1, share / 100), `At most ${pct(Math.min(1, share / 100))} on ${named.name}.`);
    if (/too much|not much|much there|less|limit|nervous|worried|risky|trust|careful|cautious|avoid/.test(text)) return setVenue('venueMax', 0.2, `At most 20% on ${named.name}.`);
  }
  if (venueTalk && !(ASKING.test(text) && actions.length)) {
    if (share != null) { const value = Math.min(1, Math.max(0.2, share / 100));
      return done(`At most ${pct(value)} on any one venue.`, custom({ maxVenueShare: value })); }
    if (/spread|diversif|concentrat|too much|not much|much there|less|limit|nervous|worried|risky|trust|careful|cautious/.test(text)) { const value = Math.min(guardrail.maxVenueShare, 0.4);
      return done(`At most ${pct(value)} on any one venue. The cap applies to every venue alike.`, custom({ maxVenueShare: value })); }
  }
  if (/spread|diversif|eggs in one basket/.test(text)) { const value = Math.min(guardrail.maxVenueShare, 0.4);
    return done(`At most ${pct(value)} on any one venue.`, custom({ maxVenueShare: value })); }

  // How much sits in the asset rather than in dollars.
  const dollars = /dollar|usd|stable|cash/.test(text);
  if (share != null && /at least|minimum|no less than|not less than/.test(text)) {
    const band = dollars ? fit(guardrail.baseBand[0], 1 - share / 100, 'high') : fit(share / 100, guardrail.baseBand[1], 'low');
    return done(`Asset share kept between ${pct(band[0])} and ${pct(band[1])}.`, custom({ baseBand: band })); }
  if (share != null && /at most|max|no more than|not more than|up to|under|below/.test(text) && /asset|exposure|token|stock|nvda|eth|tsla|dollar|usd|stable|cash/.test(text)) {
    const band = dollars ? fit(1 - share / 100, guardrail.baseBand[1], 'low') : fit(guardrail.baseBand[0], share / 100, 'high');
    return done(`Asset share kept between ${pct(band[0])} and ${pct(band[1])}.`, custom({ baseBand: band })); }
  if (/(mostly|mainly|more|majority).*(dollar|usd|stable|cash)|less exposure|low(er)? exposure|de.?risk|reduce (my )?exposure/.test(text)) return done('Asset share kept between 20% and 40%, so most of the position sits in dollars.', custom({ baseBand: [0.2, 0.4] }));
  if (/(mostly|mainly|more|majority).*(asset|token|stock|nvda|eth|tsla)|more exposure|high(er)? exposure/.test(text)) return done('Asset share kept between 60% and 80%.', custom({ baseBand: [0.6, 0.8] }));

  if (/budget|hbar|data|forecast|signal/.test(text)) {
    const value = number(/(\d+(?:\.\d+)?)\s*(?:hbar|ℏ)/) ?? (/budget/.test(text) ? number(/(\d+(?:\.\d+)?)/) : null);
    if (value != null) return done(`Data budget set to ${Math.min(2, value)} HBAR.`, custom({ dataBudget: Math.min(2, value) }));
    if (NEVER.test(text) || /free/.test(text)) return done('Data budget set to 0 HBAR. The desk will use its own free estimate.', custom({ dataBudget: 0 }));
  }
  // "Never hedge" cannot switch an action off, but the owner can refuse it every time.
  if (NEVER.test(text) && actions.length) return askFor(actions);
  return null;
}

/** Returns { guardrail, approval, reply } when the phrase is a rule, or null when it is not.
 *  A sentence may hold several rules; each clause that is understood is applied in turn. */
export function applyRule(raw, guardrail, approval) {
  const text = raw.toLowerCase().replace(/per\s?cent|percent/g, '%').replace(/three[- ]quarters?/g, '75%').replace(/two[- ]thirds?/g, '66%')
    .replace(/\b(a |one )?half\b/g, '50%').replace(/\b(a |one )?quarter\b/g, '25%').replace(/\b(a |one )?third\b/g, '33%');
  const whole = matchOne(text, guardrail, approval);
  const clauses = text.split(/[,;]|\.(?=\s|$)|\bbut\b|\balso\b|\bthen\b|\band\b(?!\s*\d)/)
    .map((clause) => clause.trim()).filter(Boolean);
  if (clauses.length < 2) return whole;
  let state = { guardrail, approval };
  const replies = [];
  for (const clause of clauses) {
    const result = matchOne(clause, state.guardrail, state.approval);
    if (result) { state = result; replies.push(result.reply); }
  }
  if (replies.length < 2) return whole ?? (replies.length ? { ...state, reply: replies[0] } : null);
  return { guardrail: state.guardrail, approval: state.approval, reply: [...new Set(replies)].join(' ') };
}

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const given = (value) => typeof value === 'number' && Number.isFinite(value);

/** Applies a structured change read from a sentence. Every value is clamped to the range of its manual control.
 *  Returns { guardrail, approval, reply }, or null when the change sets nothing. */
export function applyChange(change, guardrail, approval) {
  if (!change || change.understood === false) return null;
  const next = { ...guardrail };
  const said = [];
  if (given(change.bandLowPct) || given(change.bandHighPct)) {
    let low = clamp(Math.round(given(change.bandLowPct) ? change.bandLowPct : guardrail.baseBand[0] * 100), 0, 95);
    let high = clamp(Math.round(given(change.bandHighPct) ? change.bandHighPct : guardrail.baseBand[1] * 100), 5, 100);
    if (high - low < 5) { if (given(change.bandHighPct) && !given(change.bandLowPct)) low = Math.max(0, high - 5); else high = Math.min(100, low + 5); }
    next.baseBand = [low / 100, high / 100];
    said.push(`Asset share kept between ${low}% and ${high}%.`);
  }
  for (const [key, field, word] of [['venueMinPct', 'venueMin', 'At least'], ['venueMaxPct', 'venueMax', 'At most']]) {
    for (const venue of VENUES) {
      const value = change[key]?.[venue.id];
      if (!given(value)) continue;
      const share = clamp(Math.round(value), 0, 100) / 100;
      next[field] = { ...next[field], [venue.id]: share };
      said.push(field === 'venueMin' ? `At least ${pct(share)} stays on ${venue.name}.` : `At most ${pct(share)} on ${venue.name}.`);
    }
  }
  if (given(change.maxVenueSharePct)) { next.maxVenueShare = clamp(Math.round(change.maxVenueSharePct), 20, 100) / 100; said.push(`At most ${pct(next.maxVenueShare)} on any one venue.`); }
  if (given(change.maxActionSharePct)) { next.maxActionShare = clamp(Math.round(change.maxActionSharePct), 10, 100) / 100; said.push(`At most ${pct(next.maxActionShare)} of the position in one action.`); }
  if (given(change.dataBudgetHbar)) { next.dataBudget = Math.round(clamp(change.dataBudgetHbar, 0, 2) * 100) / 100; said.push(`Data budget set to ${next.dataBudget} HBAR.`); }
  let nextApproval = approval;
  const ask = [...new Set((Array.isArray(change.askBefore) ? change.askBefore : []).filter((id) => Object.hasOwn(ACTION_LABELS, id)))];
  if (change.approvalMode === 'manual') { nextApproval = { mode: 'manual', ask: [] }; said.push('I will ask you before every action.'); }
  else if (change.approvalMode === 'auto' && !ask.length) { nextApproval = { mode: 'auto', ask: [] }; said.push('Anything inside your limits runs without asking.'); }
  else if (ask.length) {
    const all = [...new Set([...(approval.mode === 'selected' ? approval.ask : []), ...ask])];
    nextApproval = { mode: 'selected', ask: all };
    said.push(`I will ask before: ${all.map((id) => ACTION_LABELS[id].toLowerCase()).join(', ')}.`);
  }
  if (!said.length) return null;
  const limitsChanged = ['baseBand', 'maxVenueShare', 'maxActionShare', 'dataBudget', 'venueMin', 'venueMax'].some((key) => next[key] !== guardrail[key]);
  return { guardrail: limitsChanged ? { ...next, label: 'Custom' } : guardrail, approval: nextApproval, reply: said.join(' ') };
}

/** Which limits differ between two states, as stable names. Used to tell which rule set what. */
export function changedFields(before, after) {
  const fields = [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const key of ['baseBand', 'maxVenueShare', 'maxActionShare', 'dataBudget']) if (!same(before.guardrail[key], after.guardrail[key])) fields.push(key);
  for (const key of ['venueMin', 'venueMax']) for (const { id } of VENUES) if ((before.guardrail[key]?.[id] ?? null) !== (after.guardrail[key]?.[id] ?? null)) fields.push(`${key}.${id}`);
  if (!same(before.approval, after.approval)) fields.push('approval');
  return fields;
}

/** Reasons a set of limits cannot hold together. Empty when they can. `picked` is the venues the owner chose. */
export function findConflicts(guardrail, picked = VENUES.map(({ id }) => id)) {
  const problems = [];
  const name = (id) => VENUES.find((venue) => venue.id === id).name;
  let floors = 0;
  for (const { id } of VENUES) {
    const floor = venueFloor(guardrail, id);
    if (!floor) continue;
    floors += floor;
    if (!picked.includes(id)) problems.push(`${name(id)} is not one of the venues you chose, so nothing can be kept there. Add it in the Venues step first.`);
    else if (floor > venueCap(guardrail, id) + 1e-9) {
      problems.push(guardrail.venueMax?.[id] != null && guardrail.venueMax[id] < guardrail.maxVenueShare
        ? `You asked for at least ${pct(floor)} on ${name(id)}, but another rule allows at most ${pct(guardrail.venueMax[id])} there.`
        : `You asked for at least ${pct(floor)} on ${name(id)}, but the cap for any one venue is ${pct(guardrail.maxVenueShare)}. Raise "Most on one venue" first.`);
    }
  }
  if (floors > 1 + 1e-9) problems.push(`The minimums you set add up to ${pct(floors)}, which is more than the whole position.`);
  const room = picked.reduce((sum, id) => sum + venueCap(guardrail, id), 0);
  if (floors <= 1 && room < floors - 1e-9) problems.push('The venue caps leave less room than the minimums need.');
  if (guardrail.baseBand[0] >= guardrail.baseBand[1]) problems.push('The lowest asset share must be below the highest.');
  return problems;
}

/** The starting split across venues, moved the least needed to respect each venue's floor and cap. */
export function fitShares(shares, guardrail) {
  const ids = Object.keys(shares).filter((id) => shares[id] > 0);
  let next = Object.fromEntries(ids.map((id) => [id, shares[id]]));
  for (let round = 0; round < 6; round += 1) {
    const fixed = {};
    for (const id of ids) {
      if (next[id] < venueFloor(guardrail, id)) fixed[id] = venueFloor(guardrail, id);
      else if (next[id] > venueCap(guardrail, id)) fixed[id] = venueCap(guardrail, id);
    }
    if (!Object.keys(fixed).length) break;
    const free = ids.filter((id) => !(id in fixed));
    const left = 1 - Object.values(fixed).reduce((sum, value) => sum + value, 0);
    const weight = free.reduce((sum, id) => sum + next[id], 0);
    next = Object.fromEntries(ids.map((id) => [id, id in fixed ? fixed[id] : weight > 0 ? Math.max(0, left) * next[id] / weight : 0]));
  }
  return next;
}

/** What the desk will enforce, as short lines for display. */
export function describeRules(guardrail, approval) {
  const venueLines = VENUES.flatMap(({ id, name }) => [
    guardrail.venueMin?.[id] ? `At least ${pct(guardrail.venueMin[id])} on ${name}` : null,
    guardrail.venueMax?.[id] != null ? `At most ${pct(guardrail.venueMax[id])} on ${name}` : null,
  ]).filter(Boolean);
  return [
    `Asset share ${pct(guardrail.baseBand[0])}–${pct(guardrail.baseBand[1])}`,
    `At most ${pct(guardrail.maxVenueShare)} on one venue`,
    ...venueLines,
    `At most ${pct(guardrail.maxActionShare)} in one action`,
    `Data budget ${guardrail.dataBudget} HBAR`,
    approval.mode === 'auto' ? 'Approvals: automatic inside the guardrail' : approval.mode === 'manual' ? 'Approvals: ask every time'
      : `Approvals: ask before ${approval.ask.map((id) => ACTION_LABELS[id].toLowerCase()).join(', ')}`,
  ];
}

const KEY = 'makermind.setup.v1';
export const saveSetup = (setup) => { try { window.localStorage.setItem(KEY, JSON.stringify(setup)); } catch { /* private mode */ } };
export const loadSetup = () => { try { return JSON.parse(window.localStorage.getItem(KEY) ?? 'null'); } catch { return null; } };
