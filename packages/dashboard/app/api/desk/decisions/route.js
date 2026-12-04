import { openDeskDecisionStore } from '../../../../../decision/desk-decisions.mjs';
import { verifyOwnerApproval } from '../../../../../decision/desk-approval.mjs';
import { verifiedOwner } from '../../../../lib/verified.js';

export const dynamic = 'force-dynamic';

const DATABASE = process.env.MAKERMIND_DECISIONS_DATABASE_URL || process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL || null;
const json = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function store() {
  if (!DATABASE) throw new Error('The decision ledger is not configured. Set MAKERMIND_DECISIONS_DATABASE_URL.');
  return openDeskDecisionStore(DATABASE);
}

export async function GET(request) {
  const url = new URL(request.url);
  const owner = verifiedOwner(request);
  const id = url.searchParams.get('id');
  try {
    const database = store();
    try {
      if (id) return json({ status: 'ok', decision: await database.read({ owner, id }), owner });
      return json({ status: 'ok', decisions: await database.list(owner), owner });
    } finally { await database.close(); }
  } catch (error) {
    return json({ status: 'unavailable', owner, error: error.message, decisions: [] }, 503);
  }
}

export async function POST(request) {
  let body;
  try { body = await request.json(); } catch { return json({ status: 'error', error: 'JSON body required' }, 400); }
  const owner = body.owner ?? verifiedOwner(request);
  const intent = body.intent ?? 'create';
  let database;
  try {
    database = store();
    if (intent === 'create') {
      const decision = await database.create({ ...body, owner });
      return json({ status: 'ok', decision, owner }, 201);
    }
    if (!body.id) return json({ status: 'error', error: 'A decision ID is required' }, 400);
    if (intent === 'reject') {
      const decision = await database.reject({ owner, id: body.id, reason: body.reason ?? 'OWNER_REJECTED' });
      return json({ status: 'ok', decision, owner });
    }
    if (intent === 'approve') {
      const decision = await database.read({ owner, id: body.id });
      if (!decision) return json({ status: 'error', error: 'Unknown owner decision' }, 404);
      if (decision.owner !== owner) return json({ status: 'error', error: 'Wrong owner' }, 403);
      if (decision.status === 'vetoed') return json({ status: 'error', error: 'A vetoed decision cannot be approved', decision }, 409);
      if (decision.expired || Date.parse(decision.expiresAt) <= Date.now()) {
        const expired = await database.expire(owner);
        return json({ status: 'error', error: 'Decision approval expired', decision: expired.find(({ id }) => id === body.id) ?? decision }, 409);
      }
      const approval = await verifyOwnerApproval({ decision, transactionId: body.transactionId });
      const updated = await database.approve({ owner, id: body.id, termsHash: body.termsHash ?? decision.termsHash, approval });
      return json({ status: 'ok', decision: updated, owner });
    }
    return json({ status: 'error', error: 'Unsupported intent' }, 400);
  } catch (error) {
    return json({ status: 'error', error: error.message, owner }, /not configured|Unknown owner/.test(error.message) ? 503 : 400);
  } finally {
    await database?.close().catch(() => {});
  }
}
