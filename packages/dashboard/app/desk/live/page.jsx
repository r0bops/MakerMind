import LiveDesk from './live-desk';

export const metadata = { title: 'Your desk · MakerMind' };

export default async function Page({ searchParams }) {
  const { asset } = await searchParams;
  return <LiveDesk initialAsset={asset} />;
}
