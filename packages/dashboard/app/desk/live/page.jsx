import LiveDesk from './live-desk';
import BacktestDesk from './backtest-desk';

export const metadata = { title: 'Your desk · MakerMind' };

export default async function Page({ searchParams }) {
  const { asset, mode } = await searchParams;
  return mode === 'depeg' || mode === 'hims' ? <BacktestDesk key={mode} mode={mode} /> : <LiveDesk initialAsset={asset} />;
}
