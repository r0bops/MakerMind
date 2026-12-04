import { scoringManifest } from '../../../decision/scoring-fingerprint.mjs';
import Onboard from './onboard';

export const metadata = { title: 'Set up your desk · MakerMind' };

export default function Page() {
  let quant = null;
  try { quant = scoringManifest(); } catch { /* The page still works without the server-side fingerprint. */ }
  return <Onboard quantHash={quant?.sha256 ?? null} quantCommit={quant?.commit ?? null} />;
}
