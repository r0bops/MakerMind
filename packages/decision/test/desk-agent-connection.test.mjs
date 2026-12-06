import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PrivateKey } from '@hiero-ledger/sdk';
import { deskAgentConnection, deskJournalKey, publicDeskRegistrations } from '../desk-agent-connection.mjs';
import identities from '../fixtures/hedera-agent-identities.json' with { type: 'json' };

test('a dedicated connection exposes public IDs for exactly one owner and vault', t => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-agent-test-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'desk.json');
  const owner = '0.0.101', vault = '0.0.102', executor = '0.0.103';
  const persist = fields => writeFileSync(file, JSON.stringify({ network: 'hedera:testnet', owner, vault,
    coordination: { ...identities.coordination, unrelated: 'private fixture', ...fields } }));
  persist({});
  assert.deepEqual(deskAgentConnection(owner, vault, executor, file), { ...identities.coordination, dedicated: true });
  assert.throws(() => deskAgentConnection(owner, '0.0.104', executor, file), /different desk/);
  assert.throws(() => deskAgentConnection('0.0.104', vault, executor, file), /different desk/);
  assert.throws(() => deskAgentConnection(owner, vault, identities.coordination.risk, file), /overlap/);
  persist({ confirmedSequence: 0 });
  assert.throws(() => deskAgentConnection(owner, vault, executor, file), /sequence/);
  assert.equal(deskAgentConnection(owner, vault, executor, '').topic, '0.0.11720942');
});

test('a dedicated worker reads only the requested desk role from its operator journal', t => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-role-keys-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prefix = join(dir, 'desk'), owner = '0.0.101', vault = '0.0.102', executor = '0.0.103';
  const file = prefix + '.desk-connection.json';
  const manifest = { network: 'hedera:testnet', owner, vault, coordination: identities.coordination };
  writeFileSync(file, JSON.stringify(manifest));
  const decision = { owner, vault, network: manifest.network, market: { vault: { executor } }, coordination: deskAgentConnection(owner, vault, executor, file) };
  const risk = PrivateKey.generateECDSA();
  writeFileSync(prefix + '.risk-secret.json', JSON.stringify(risk.toStringRaw()));
  assert.equal(deskJournalKey(decision, 'risk', prefix).publicKey.toStringRaw(), risk.publicKey.toStringRaw());
  assert.throws(() => deskJournalKey(decision, 'analyst', prefix), /private provisioning journal/);
  assert.throws(() => deskJournalKey({ ...decision, vault: '0.0.999' }, 'risk', prefix), /different desk/);
  assert.throws(() => deskJournalKey({ ...decision, network: 'hedera:mainnet' }, 'risk', prefix), /testnet/);
  assert.throws(() => deskJournalKey({ ...decision, coordination: identities.coordination }, 'risk', prefix), /dedicated/);
  assert.throws(() => deskJournalKey(decision, '../outside', prefix), /Analyst or Risk Officer/);
  writeFileSync(file, JSON.stringify({ ...manifest, coordination: { ...identities.coordination, topic: '0.0.999' } }));
  assert.throws(() => deskJournalKey(decision, 'risk', prefix), /differs from the prepared decision/);
});

test('the worker and public registry bind to the same owner/vault and expose only role IDs', t => {
  const dir = mkdtempSync(join(tmpdir(), 'public-desks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = process.env.MAKERMIND_DESK_PUBLIC_REGISTRY;
  t.after(() => { if (previous === undefined) delete process.env.MAKERMIND_DESK_PUBLIC_REGISTRY; else process.env.MAKERMIND_DESK_PUBLIC_REGISTRY = previous; });
  process.env.MAKERMIND_DESK_PUBLIC_REGISTRY = dir;
  const manifest = { network: 'hedera:testnet', owner: '0.0.11', vault: '0.0.12', executor: '0.0.13',
    unrelated: 'never expose', coordination: identities.coordination };
  const file = join(dir, '0.0.11--0.0.12.desk-connection.json');
  writeFileSync(file, JSON.stringify(manifest));
  writeFileSync(join(dir, 'unrelated.json'), 'not a manifest');
  const { analyst, risk, topic } = deskAgentConnection(manifest.owner, manifest.vault, manifest.executor);
  assert.deepEqual(publicDeskRegistrations(), [{ owner: manifest.owner, vault: manifest.vault, executor: manifest.executor, analyst, risk, topic }]);
  assert.throws(() => deskAgentConnection(manifest.owner, manifest.vault, '0.0.99'), /executor differs/);
  assert.throws(() => deskAgentConnection(manifest.owner, '0.0.14', manifest.executor), /ENOENT/);
  writeFileSync(file, JSON.stringify({ ...manifest, vault: '0.0.14' }));
  assert.throws(() => publicDeskRegistrations(), /filename differs/);
});
