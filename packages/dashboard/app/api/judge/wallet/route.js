import { claimWallet } from '../../../../../decision/judge-funding.mjs';

export async function POST(request) {
  const options = { headers: { 'Cache-Control': 'no-store' } };
  let body;
  try { body = await request.json(); }
  catch { return Response.json({ error: 'Expected a wallet claim.' }, { ...options, status: 400 }); }
  try { return Response.json(await claimWallet(body), options); }
  catch (error) {
    const expected = [400, 403, 409, 503].includes(error.status);
    return Response.json({ error: expected ? error.message : 'Funding could not be verified. Retry with the same wallet.' },
      { ...options, status: expected ? error.status : 503 });
  }
}
