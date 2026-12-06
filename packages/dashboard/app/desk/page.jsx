import { readDeskRegistrations } from '../../lib/desk-registrations';
import Desk from './desk';
import OperatorDesk from './operator-desk';
import { OwnerControls } from './owner-controls';

export const metadata = { title: 'MakerMind desk' };

export default async function Page({ searchParams }) {
  const { mode, scenario, asset, view, demo } = await searchParams;
  if (process.env.MAKERMIND_SCAFFOLD_DESK === '1') {
    return mode === 'depeg' || mode === 'hims' ? <Desk initialMode={mode} scaffoldReplay guestReplay={demo === '1'} /> : <OperatorDesk />;
  }
  return <><Desk registrations={readDeskRegistrations()} initialMode={mode} initialScenario={scenario} initialAsset={asset} initialView={view} mainnetAudit={Boolean(process.env.MAKERMIND_MAINNET_AUDIT_TOPIC && process.env.MAKERMIND_MAINNET_AUDIT_EXECUTOR)} /><OwnerControls /></>;
}
