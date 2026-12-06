import hederaDecision from '../../../decision/fixtures/hedera-live-decision.json';
import Demo from './demo';

export const metadata = { title: 'Hedera testnet walkthrough · MakerMind' };

export default async function Page({ searchParams }) {
  const { swap } = await searchParams;
  const initialSwap = typeof swap === 'string' && /^0x[0-9a-f]{64}$/i.test(swap) ? swap : '';
  return <Demo initialSwap={initialSwap} hederaDecision={hederaDecision} />;
}
