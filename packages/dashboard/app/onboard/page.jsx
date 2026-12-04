import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Onboard from './onboard';

export const metadata = { title: 'Set up your desk · MakerMind' };

// The Quant is code, not a model. Its identity is the fingerprint of that code.
function quantFingerprint() {
  try { return createHash('sha256').update(readFileSync(join(process.cwd(), 'lib', 'desk-engine.js'))).digest('hex'); } catch { return null; }
}

export default function Page() {
  return <Onboard quantHash={quantFingerprint()} />;
}
