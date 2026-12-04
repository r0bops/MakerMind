import { readFileSync } from 'node:fs';
import { scoreFixture } from '../../../../../decision/quant-scoring.mjs';
import { scoringManifest } from '../../../../../decision/scoring-fingerprint.mjs';

export const dynamic = 'force-dynamic';

export async function GET() {
  const fixture = JSON.parse(readFileSync(new URL('../../../../../decision/fixtures/quant-scoring.json', import.meta.url), 'utf8'));
  const manifest = scoringManifest();
  const { output } = scoreFixture(fixture.input);
  return Response.json({
    ...manifest,
    fixture: 'packages/decision/fixtures/quant-scoring.json',
    input: fixture.input,
    scores: output,
    recorded: fixture.recorded,
    verified: fixture.recorded?.sha256 === manifest.sha256 && JSON.stringify(output) === JSON.stringify(fixture.expected),
    verifyCommand: 'npm run verify:scoring --prefix packages/decision',
  }, { headers: { 'Cache-Control': 'no-store' } });
}
