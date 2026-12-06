import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deskAgentConnection } from '../desk-agent-connection.mjs';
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
