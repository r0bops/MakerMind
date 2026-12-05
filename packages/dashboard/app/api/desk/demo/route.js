import { readDemoSwap, verifyDemoRehearsal } from '../../../../../decision/hedera-demo.mjs';

export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };
let rehearsal;
let expires = 0;

function readRehearsal() {
  if (!rehearsal || Date.now() >= expires) {
    expires = Date.now() + 120_000;
    rehearsal = verifyDemoRehearsal().catch((error) => {
      rehearsal = null;
      throw error;
    });
  }
  return rehearsal;
}

export async function GET(request) {
  const hash = new URL(request.url).searchParams.get('hash');
  try {
    if (hash !== null) return Response.json(await readDemoSwap(hash), { headers });
    return Response.json(await readRehearsal(), { headers });
  } catch (error) {
    return Response.json({ error: error.message }, { headers, status: hash === null ? 502 : 422 });
  }
}
