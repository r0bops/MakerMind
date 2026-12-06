import { readDeskRegistrations } from '../../../lib/desk-registrations';
import LiveDesk from './live-desk';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your desk · MakerMind' };

export default async function Page({ searchParams }) {
  const { asset, owner, vault } = await searchParams;
  const scoped = owner !== undefined || vault !== undefined;
  const registrations = scoped ? readDeskRegistrations() : [];
  const team = registrations?.find(row => row.owner === owner && row.vault === vault);
  return <LiveDesk key={JSON.stringify([owner, vault])} initialAsset={asset} readOnly={scoped} team={team ?? null} registryUnavailable={registrations === null} />;
}
