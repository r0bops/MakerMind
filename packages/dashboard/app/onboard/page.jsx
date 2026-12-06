import { redirect } from 'next/navigation';
import { scoringManifest } from '../../../decision/scoring-fingerprint.mjs';
import { VERIFIED_MARKET } from '../../../decision/hedera-market.mjs';
import { SAUCERSWAP_POSITION } from '../../../decision/saucerswap-position.mjs';
import Onboard from './onboard';

export const metadata = { title: 'Set up your desk · MakerMind' };

export default async function Page({ searchParams }) {
  const { flow } = await searchParams;
  if (flow === 'simulation') redirect('/desk?view=scenarios');
  let quant = null;
  try { quant = scoringManifest(); } catch { /* The page still works without the server-side fingerprint. */ }
  return <Onboard fundedTemplate={flow === 'template'} providedWallet={flow === 'template-simulation' ? { account: VERIFIED_MARKET.vault.owner, address: VERIFIED_MARKET.vault.ownerAddress, fundingTokens: [SAUCERSWAP_POSITION.quote, VERIFIED_MARKET.quote] } : null} quantHash={quant?.sha256 ?? null} quantCommit={quant?.commit ?? null} />;
}
