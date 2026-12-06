import { fundDesk } from '../../../../../decision/desk-faucet.mjs';

export async function POST(request) {
  const options = { headers: { 'Cache-Control': 'no-store' } };
  let body;
  try { body = await request.json(); }
  catch { return Response.json({ error: 'Expected a funding request.' }, { ...options, status: 400 }); }
  try { return Response.json(await fundDesk(body), options); }
  catch (error) {
    const expected = [400, 403, 503].includes(error.status);
    return Response.json({ error: expected ? error.message : 'Funding did not complete. Try again with the same wallet.' },
      { ...options, status: expected ? error.status : 502 });
  }
}
