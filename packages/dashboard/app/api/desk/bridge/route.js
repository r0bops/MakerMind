import { relay } from '../../../../../decision/desk-bridge.mjs';

export async function POST(request) {
  const options = { headers: { 'Cache-Control': 'no-store' } };
  let body;
  try { body = await request.json(); }
  catch { return Response.json({ error: 'Expected the transfers to relay.' }, { ...options, status: 400 }); }
  try { return Response.json(await relay(body), options); }
  catch (error) {
    const expected = [400, 409, 503].includes(error.status);
    return Response.json({ error: expected ? error.message : 'The relayer could not deliver. Try again.' }, { ...options, status: expected ? error.status : 502 });
  }
}
