import { prepareDemoFunding } from '../../../../../../decision/hedera-demo-funding.mjs';

export const dynamic = 'force-dynamic';

export async function GET() {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    return Response.json(await prepareDemoFunding(), { headers });
  } catch (error) {
    return Response.json({ error: error.message }, { headers, status: 502 });
  }
}
