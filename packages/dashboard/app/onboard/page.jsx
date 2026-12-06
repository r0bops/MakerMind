import { redirect } from 'next/navigation';
import { scoringManifest } from '../../../decision/scoring-fingerprint.mjs';
import { VERIFIED_MARKET } from '../../../decision/hedera-market.mjs';
import { SAUCERSWAP_POSITION } from '../../../decision/saucerswap-position.mjs';
import { readDeskRegistrations } from '../../lib/desk-registrations';
import Onboard from './onboard';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Set up your desk · MakerMind' };

export default async function Page({ searchParams }) {
  const { flow, owner, vault } = await searchParams;
  if (flow === 'simulation') redirect('/desk?view=scenarios');
  let quant = null;
  try { quant = scoringManifest(); } catch { /* The page still works without the server-side fingerprint. */ }
  return <Onboard registrations={flow === 'template' ? [] : readDeskRegistrations()} initialScope={typeof owner === 'string' && typeof vault === 'string' ? owner + '/' + vault : ''} providedWallet={flow === 'template' ? { account: VERIFIED_MARKET.vault.owner, address: VERIFIED_MARKET.vault.ownerAddress, fundingTokens: [SAUCERSWAP_POSITION.quote, VERIFIED_MARKET.quote] } : null} quantHash={quant?.sha256 ?? null} quantCommit={quant?.commit ?? null} />;
}
