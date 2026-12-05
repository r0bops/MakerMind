import Desk from './desk';

export const metadata = { title: 'MakerMind desk' };

export default async function Page({ searchParams }) {
  const { mode, source, asset, view } = await searchParams;
  return <Desk initialMode={mode} initialSource={source} initialAsset={asset} initialView={view} />;
}
