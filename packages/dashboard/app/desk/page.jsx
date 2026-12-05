import Desk from './desk';

export const metadata = { title: 'MakerMind desk' };

export default async function Page({ searchParams }) {
  const { mode, scenario, asset, view } = await searchParams;
  return <Desk initialMode={mode} initialScenario={scenario} initialAsset={asset} initialView={view} />;
}
