import { fallbackVault, previewTrail, readDecisionTrail, readVault } from '../../../lib/data.js';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const requested = new URL(request.url).searchParams.get('vault');
  const [vault, timeline] = await Promise.allSettled([readVault(requested), readDecisionTrail()]);
  return Response.json({
    vault: vault.status === 'fulfilled' ? vault.value : fallbackVault(requested),
    timeline: timeline.status === 'fulfilled' ? timeline.value : previewTrail,
  }, { headers: { 'Cache-Control': 'no-store' } });
}
