import JudgeWallet from './wallet';

export const metadata = { title: 'Personal desk · MakerMind' };
export default async function Page({ searchParams }) {
  const params = await searchParams;
  return <JudgeWallet createNew={params.new === '1'} />;
}
