import hederaDecision from '../../../decision/fixtures/hedera-live-decision.json';
import Demo from './demo';

export const metadata = { title: 'Hedera testnet walkthrough · MakerMind' };

export default async function Page({ searchParams }) {
  const { swap } = await searchParams;
  const initialSwap = typeof swap === 'string' && /^0x[0-9a-f]{64}$/i.test(swap) ? swap : '';
  // The walkthrough video lives on the ETHGlobal showcase page. Set MAKERMIND_DEMO_VIDEO_URL to a YouTube, Loom, Vimeo
  // or video-file link to play it on this page instead.
  return <Demo initialSwap={initialSwap} hederaDecision={hederaDecision} videoUrl={process.env.MAKERMIND_DEMO_VIDEO_URL || 'https://ethglobal.com/showcase/makermind-j5orp'} />;
}
