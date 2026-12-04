import { lookupReceipt } from '../../../lib/data.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const id = new URL(request.url).searchParams.get('id') ?? '';
  try {
    const receipt = await lookupReceipt(id);
    return Response.json(receipt ?? { status: 'invalid' }, { status: receipt ? 200 : 400, headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503 });
  }
}
