import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PrivateKey } from '@hiero-ledger/sdk';
import { deskAgentConnection, deskJournalKey } from '../desk-agent-connection.mjs';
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
