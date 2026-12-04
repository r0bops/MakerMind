import { fallbackVault, previewTrail, readDecisionTrail, readVault } from '../../../lib/data.js';

export const dynamic = 'force-dynamic';

export async function GET() {
  const [vault, timeline] = await Promise.allSettled([readVault(), readDecisionTrail()]);
  return Response.json({
    vault: vault.status === 'fulfilled' ? vault.value : fallbackVault(),
    timeline: timeline.status === 'fulfilled' ? timeline.value : previewTrail,
  }, { headers: { 'Cache-Control': 'no-store' } });
}
