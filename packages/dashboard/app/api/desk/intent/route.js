import Anthropic from '@anthropic-ai/sdk';
import { ACTION_LABELS } from '../../../../lib/desk-engine';

// Turns one sentence from the owner into a change to the desk's limits. The model only fills in a fixed
// set of fields; the browser clamps every value to the same ranges as the manual controls before using it.
const ACTIONS = Object.keys(ACTION_LABELS);
const optional = (type) => ({ type: [type, 'null'] });
const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['understood', 'bandLowPct', 'bandHighPct', 'maxVenueSharePct', 'maxActionSharePct', 'dataBudgetHbar', 'approvalMode', 'askBefore', 'note'],
  properties: {
    understood: { type: 'boolean' },
    bandLowPct: optional('number'), bandHighPct: optional('number'),
    maxVenueSharePct: optional('number'), maxActionSharePct: optional('number'), dataBudgetHbar: optional('number'),
    approvalMode: { type: ['string', 'null'], enum: ['auto', 'manual', 'selected', null] },
    askBefore: { type: 'array', items: { type: 'string', enum: ACTIONS } },
    note: { type: 'string' },
  },
};
const SYSTEM = `You set the limits of an automated liquidity-provision desk from one sentence written by its owner.
The desk holds a position in one asset and a dollar token across several trading venues. Its limits are:
- bandLowPct, bandHighPct: the lowest and highest share of the portfolio that may sit in the asset (0-100). Less exposure or lower risk means a narrower band.
- maxVenueSharePct: the most that may sit on any single venue (20-100).
- maxActionSharePct: the most the desk may move in a single action (10-100).
- dataBudgetHbar: the most the desk may spend per day buying forecasts, in HBAR (0-2).
- approvalMode: "auto" (acts alone inside the limits), "manual" (asks before every action), or "selected" (asks only before the actions in askBefore).
- askBefore: which actions need the owner's approval. ${ACTIONS.map((id) => `${id} = ${ACTION_LABELS[id].toLowerCase()}`).join('; ')}.
Set only the fields the sentence changes and leave every other field null, with askBefore empty. Work out numbers the owner implies: "half" is 50, "a quarter" is 25, "cautious" or "tight" means lower caps than the current ones.
If the sentence is not about these limits, or asks for something the desk cannot enforce with them, set understood to false and say why in note, in one short plain sentence addressed to the owner. Otherwise leave note empty.`;

const hits = new Map();
function limited(client) {
  const now = Date.now();
  const recent = (hits.get(client) ?? []).filter((time) => now - time < 60_000);
  hits.set(client, [...recent, now]);
  if (hits.size > 500) hits.clear();
  return recent.length >= 15;
}

export async function POST(request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (origin && origin !== new URL(request.url).origin && origin !== `https://${host}` && origin !== `http://${host}`) {
    return Response.json({ error: 'Open this from the desk.' }, { status: 403 });
  }
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) return Response.json({ error: 'Rule reading is not configured.' }, { status: 503 });
  let text, guardrail, approval;
  try {
    ({ text, guardrail, approval } = await request.json());
    if (typeof text !== 'string' || !text.trim() || text.length > 300) throw new Error();
  } catch { return Response.json({ error: 'Send one rule of up to 300 characters.' }, { status: 400 }); }
  const client = request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for')?.split(',')[0] || 'anonymous';
  if (limited(client)) return Response.json({ error: 'Too many rules at once. Try again in a minute.' }, { status: 429 });

  const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
  const current = { bandLowPct: number(guardrail?.baseBand?.[0] * 100), bandHighPct: number(guardrail?.baseBand?.[1] * 100),
    maxVenueSharePct: number(guardrail?.maxVenueShare * 100), maxActionSharePct: number(guardrail?.maxActionShare * 100),
    dataBudgetHbar: number(guardrail?.dataBudget), approvalMode: ['auto', 'manual', 'selected'].includes(approval?.mode) ? approval.mode : 'auto',
    askBefore: Array.isArray(approval?.ask) ? approval.ask.filter((id) => ACTIONS.includes(id)) : [] };
  try {
    // A key that is not tied to one workspace needs the workspace named on each request.
    const workspace = process.env.ANTHROPIC_WORKSPACE_ID;
    const anthropic = new Anthropic(workspace ? { defaultHeaders: { 'anthropic-workspace-id': workspace } } : {});
    const response = await anthropic.messages.create({
      model: 'claude-opus-5-5', max_tokens: 2000, system: SYSTEM,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content: `Current limits: ${JSON.stringify(current)}\n\nThe owner wrote: ${JSON.stringify(text.trim())}` }],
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
