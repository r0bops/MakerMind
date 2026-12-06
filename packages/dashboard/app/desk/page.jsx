import Desk from './desk';
import { OwnerControls } from './owner-controls';

export const metadata = { title: 'MakerMind desk' };

export default async function Page({ searchParams }) {
  const { mode, scenario, asset, view, serial, access } = await searchParams;
  return <><Desk initialMode={mode} initialScenario={scenario} initialAsset={asset} initialView={view} templateSerial={typeof serial === 'string' ? serial : undefined} templateAccess={access} /><OwnerControls /></>;
}
