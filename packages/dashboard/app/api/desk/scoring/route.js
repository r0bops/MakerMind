import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scoreFixture } from '../../../../../decision/quant-scoring.mjs';
import { scoringManifest, scoringCommitHash } from '../../../../../decision/scoring-fingerprint.mjs';

export const dynamic = 'force-dynamic';

function fixtureFile() {
  const candidates = [
    join(process.cwd(), 'fixtures', 'quant-scoring.json'),
    join(process.cwd(), '..', 'decision', 'fixtures', 'quant-scoring.json'),
    join(process.cwd(), 'packages', 'decision', 'fixtures', 'quant-scoring.json'),
    join(process.env.MAKERMIND_DECISION_ROOT ?? '', 'fixtures', 'quant-scoring.json'),
  ];
  const found = candidates.find((path) => path && existsSync(path));
  if (!found) throw new Error('Quant scoring fixture was not found');
  return found;
}

export async function GET() {
  const fixture = JSON.parse(readFileSync(fixtureFile(), 'utf8'));
  const manifest = scoringManifest();
  let commitVerified = null;
  try { commitVerified = scoringCommitHash(fixture.recorded?.commit) === fixture.recorded?.sha256; } catch { /* Images may omit Git history. */ }
  const { output } = scoreFixture(fixture.input);
  return Response.json({
    ...manifest,
    fixture: 'packages/decision/fixtures/quant-scoring.json',
    input: fixture.input,
    scores: output,
    recorded: fixture.recorded,
    commitVerified,
    verified: commitVerified === true && fixture.recorded?.sha256 === manifest.sha256 && JSON.stringify(output) === JSON.stringify(fixture.expected),
    verifyCommand: 'npm run verify:scoring --prefix packages/decision',
  }, { headers: { 'Cache-Control': 'no-store' } });
}
