import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainnetIdentities, pilotConfig } from '../../../scaffold/operator-profile.mjs';

const owner = { accountId: '0.0.101', address: '0x' + '1'.repeat(40) };
const executor = { accountId: '0.0.102', address: '0x' + '2'.repeat(40) };
const ethereumOwner = '0x' + '3'.repeat(40);
const profile = { network: 'mainnet', owner: owner.accountId, agentAccount: executor.accountId,
  module: 'scaffold/example-agent.mjs', mainnet: { ethereumOwner } };

test('saved mainnet wallets bind both action legs to their roles', () => {
  const accounts = mainnetIdentities(profile, owner, executor);
  assert.equal(accounts.ownerId, owner.accountId);
  assert.equal(accounts.executorId, executor.accountId);
  assert.deepEqual(pilotConfig(accounts, { ethereum: { tokenId: '7' } }), {
    hedera: { owner: owner.address, executor: executor.address }, ethereum: { owner: ethereumOwner, tokenId: '7' },
  });
  assert.throws(() => pilotConfig(accounts, { ethereum: { owner: owner.address } }), /conflicts/);
  assert.throws(() => pilotConfig(accounts, { hedera: { executor: owner.address } }), /conflicts/);
  assert.throws(() => mainnetIdentities(profile, owner, owner), /separate/);
  assert.throws(() => mainnetIdentities({ ...profile, network: 'testnet' }, owner, executor), /mainnet profile/);
  assert.throws(() => mainnetIdentities({ ...profile, mainnet: { ethereumOwner, ownerAlias: executor.address } }, owner, executor), /differs/);
  assert.throws(() => mainnetIdentities({ ...profile, mainnet: { ethereumOwner: '0x' + '0'.repeat(40) } }, owner, executor), /nonzero/);
});

test('terminal wizard round-trips a project-local profile and drops pilot identities on testnet', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'scaffold-operator-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const scaffold = fileURLToPath(new URL('../../../scaffold', import.meta.url));
  await symlink(scaffold, join(cwd, 'scaffold'));
  const setup = args => execFileSync(process.execPath, [join(scaffold, 'operator.mjs'), 'setup', ...args], { cwd, stdio: 'pipe' });
  const path = join(cwd, '.makermind/operator.json');
  setup(['--network', 'mainnet', '--owner', owner.accountId, '--agent-account', executor.accountId,
    '--ethereum-owner', ethereumOwner, '--owner-alias', owner.address]);
  setup([]);
  assert.deepEqual(JSON.parse(await readFile(path)).mainnet, { ethereumOwner, ownerAlias: owner.address });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.throws(() => setup(['--network', 'testnet']), /owner/);
  setup(['--network', 'testnet', '--owner', owner.accountId]);
  assert.equal(JSON.parse(await readFile(path)).mainnet, undefined);
});
