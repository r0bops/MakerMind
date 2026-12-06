import { notFound } from 'next/navigation';
import { mainnetCommitments } from '../../../../decision/audit-mirror.mjs';
import { Logo, PoweredByHedera, fonts } from '../../brand';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Mainnet audit records · MakerMind' };

export default async function Page() {
  const topic = process.env.MAKERMIND_MAINNET_AUDIT_TOPIC;
  const executor = process.env.MAKERMIND_MAINNET_AUDIT_EXECUTOR;
  if (!topic || !executor) notFound();
  let result;
  try { result = await mainnetCommitments(topic, executor); } catch { /* Show the unavailable state below. */ }
  return <main className={`onboard demo-page ${fonts}`}>
    <header><Logo size={22} /><PoweredByHedera /></header>
    <div className="demo-frame"><a href="/desk?view=activity">← Desk activity</a>
      <h1>Mainnet audit records</h1>
      <p>Public commitments from topic {topic}. The desk verifies the configured executor’s signature. The owner holds the encrypted decisions.</p>
      {!result ? <p role="alert">Could not verify the topic, executor or Mirror Node response. Reload to retry.</p>
        : <><p>{result.records.length} verified encrypted records among the latest {result.examined} topic messages.</p>
          <ol>{result.records.map(record => <li key={record.sequence}>
            <strong>{record.type} · encrypted</strong><p style={{ overflowWrap: 'anywhere' }}>Commitment {record.commitment}</p>
            <a href={record.url}>Public message {record.sequence} ↗</a>
          </li>)}</ol></>}
    </div>
  </main>;
}
