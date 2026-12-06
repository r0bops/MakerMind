import Anthropic from '@anthropic-ai/sdk';
import { ACTION_LABELS, VENUES } from '../../../../lib/desk-engine';

// Turns one sentence from the owner into a change to the desk's limits. The model only fills in a fixed
// set of fields; the browser clamps every value to the same ranges as the manual controls before using it.
const ACTIONS = Object.keys(ACTION_LABELS);
const optional = (type) => ({ type: [type, 'null'] });
const VENUE_IDS = VENUES.map(({ id }) => id);
const perVenue = { type: 'object', additionalProperties: false, required: VENUE_IDS, properties: Object.fromEntries(VENUE_IDS.map((id) => [id, optional('number')])) };
const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['understood', 'bandLowPct', 'bandHighPct', 'maxVenueSharePct', 'venueMinPct', 'venueMaxPct', 'maxActionSharePct', 'dataBudgetHbar', 'approvalMode', 'askBefore', 'conflictsWith', 'conflictReason', 'note'],
  properties: {
    understood: { type: 'boolean' },
    bandLowPct: optional('number'), bandHighPct: optional('number'),
    maxVenueSharePct: optional('number'), venueMinPct: perVenue, venueMaxPct: perVenue,
    maxActionSharePct: optional('number'), dataBudgetHbar: optional('number'),
    approvalMode: { anyOf: [{ type: 'string', enum: ['auto', 'manual', 'selected'] }, { type: 'null' }] },
    askBefore: { type: 'array', items: { type: 'string', enum: ACTIONS } },
    conflictsWith: { type: 'array', items: { type: 'string' } }, conflictReason: { type: 'string' },
    note: { type: 'string' },
  },
};
const SYSTEM = `You set the limits of an automated liquidity-provision desk from one sentence written by its owner.
The desk holds a position in one asset and a dollar token across trading venues: ${VENUES.map(({ id, name }) => `${id} (${name})`).join(', ')}. Its limits are:
- bandLowPct, bandHighPct: the lowest and highest share of the portfolio that may sit in the asset rather than in dollars (0-100).
- maxVenueSharePct: the most that may sit on any single venue, whichever it is (20-100). Use this only when the owner does not name a venue.
- venueMinPct: for a named venue, the least that must always stay there (0-100).
- venueMaxPct: for a named venue, the most that may sit there (0-100).
- maxActionSharePct: the most the desk may move in a single action (10-100).
- dataBudgetHbar: the most the desk may spend per day buying forecasts, in HBAR (0-2).
- approvalMode: "auto" (acts alone inside the limits), "manual" (asks before every action), or "selected" (asks only before the actions in askBefore).
- askBefore: which actions need the owner's approval. ${ACTIONS.map((id) => `${id} = ${ACTION_LABELS[id].toLowerCase()}`).join('; ')}.

Read the sentence for what the owner means. "At least", "always keep", "never less than" set a minimum; "at most", "no more than", "cap" set a maximum. Do not turn a minimum into a maximum or the reverse.
Set only the fields the sentence changes. Leave every other field null, every venue the sentence does not name null, and askBefore empty.
Work out numbers the owner implies: "half" is 50, "a quarter" is 25. If the owner gives a direction with no number ("less on Robinhood", "be careful"), choose a sensible value relative to the current limits.

You are also given the rules the owner already added. If the new sentence contradicts one of them, or cannot hold together with it, still fill in the fields the new sentence asks for, list the exact text of each earlier rule it clashes with in conflictsWith, and explain the clash in conflictReason in one short plain sentence addressed to the owner. A rule that simply tightens or adds to earlier ones is not a conflict. Otherwise leave conflictsWith empty and conflictReason empty.

If the sentence is not about these limits, or asks for something they cannot express, set understood to false and say why in note, in one short plain sentence addressed to the owner. Otherwise leave note empty.`;

const hits = new Map();
function limited(client) {
  const now = Date.now();
  const recent = (hits.get(client) ?? []).filter((time) => now - time < 60_000);
  hits.set(client, [...recent, now]);
  if (hits.size > 500) hits.clear();
  return recent.length >= 15;
}

export async function POST(request) {
  // Behind the site's proxy the Host header is the local upstream, so the public name comes from X-Forwarded-Host.
  const origin = request.headers.get('origin');
  const hosts = [new URL(request.url).host, request.headers.get('host'), request.headers.get('x-forwarded-host')].filter(Boolean);
  let caller = null;
  try { caller = origin ? new URL(origin).host : null; } catch { caller = ''; }
  if (origin && !hosts.includes(caller)) return Response.json({ error: 'Open this from the desk.' }, { status: 403 });
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) return Response.json({ error: 'Rule reading is not configured.' }, { status: 503 });
  let text, guardrail, approval, rules, venues;
  try {
    ({ text, guardrail, approval, rules, venues } = await request.json());
    if (typeof text !== 'string' || !text.trim() || text.length > 300) throw new Error();
  } catch { return Response.json({ error: 'Send one rule of up to 300 characters.' }, { status: 400 }); }
  const client = request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for')?.split(',')[0] || 'anonymous';
  if (limited(client)) return Response.json({ error: 'Too many rules at once. Try again in a minute.' }, { status: 429 });

  const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
  const current = { bandLowPct: number(guardrail?.baseBand?.[0] * 100), bandHighPct: number(guardrail?.baseBand?.[1] * 100),
    maxVenueSharePct: number(guardrail?.maxVenueShare * 100), maxActionSharePct: number(guardrail?.maxActionShare * 100),
    venueMinPct: Object.fromEntries(VENUE_IDS.map((id) => [id, guardrail?.venueMin?.[id] != null ? number(guardrail.venueMin[id] * 100) : null])),
    venueMaxPct: Object.fromEntries(VENUE_IDS.map((id) => [id, guardrail?.venueMax?.[id] != null ? number(guardrail.venueMax[id] * 100) : null])),
    venuesInUse: Array.isArray(venues) ? venues.filter((id) => VENUE_IDS.includes(id)) : VENUE_IDS,
    dataBudgetHbar: number(guardrail?.dataBudget), approvalMode: ['auto', 'manual', 'selected'].includes(approval?.mode) ? approval.mode : 'auto',
    askBefore: Array.isArray(approval?.ask) ? approval.ask.filter((id) => ACTIONS.includes(id)) : [] };
  const earlier = (Array.isArray(rules) ? rules : []).filter((rule) => typeof rule === 'string').slice(-12).map((rule) => rule.slice(0, 300));
  try {
    // A key that is not tied to one workspace needs the workspace named on each request.
    const workspace = process.env.ANTHROPIC_WORKSPACE_ID;
    const anthropic = new Anthropic(workspace ? { defaultHeaders: { 'anthropic-workspace-id': workspace } } : {});
    const response = await anthropic.messages.create({
      model: 'claude-opus-5-5', max_tokens: 2000, system: SYSTEM,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content: `Current limits: ${JSON.stringify(current)}\n\nRules already added: ${JSON.stringify(earlier)}\n\nThe owner wrote: ${JSON.stringify(text.trim())}` }],
    });
    if (response.stop_reason !== 'end_turn') throw new Error(`stopped: ${response.stop_reason}`);
    const block = response.content.find((item) => item.type === 'text');
    return Response.json({ change: JSON.parse(block.text) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return Response.json({ error: 'The rule reader is busy. Try again in a moment.' }, { status: 429 });
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError ||
        (error instanceof Anthropic.BadRequestError && /workspace/i.test(error.message))) {
      return Response.json({ error: 'Rule reading is not configured.' }, { status: 503 });
    }
    return Response.json({ error: 'Could not read that rule just now.' }, { status: 502 });
  }
}
