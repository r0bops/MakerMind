// An optional worker connection is scoped to a single verified testnet owner and vault.
import { PrivateKey } from '@hiero-ledger/sdk';
import { canonical } from './trail.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import shared from './fixtures/hedera-coordination-veto.json' with { type: 'json' };

const idPattern = /^0\.0\.[1-9]\d{0,18}$/;
const singleManifest = () => process.env.MAKERMIND_DESK_HCS_CONNECTION ||
  (process.env.MAKERMIND_DESK_ROLE_JOURNAL && process.env.MAKERMIND_DESK_ROLE_JOURNAL + '.desk-connection.json');

function checkedConnection(manifest, owner, vault, executor) {
  if (![owner, vault].every(id => typeof id === 'string' && idPattern.test(id)) ||
      manifest.network !== 'hedera:testnet' || manifest.owner !== owner || manifest.vault !== vault) {
    throw new Error('The configured HCS connection belongs to a different desk');
  }
  if (executor !== undefined && (typeof executor !== 'string' || !idPattern.test(executor))) throw new Error('Invalid desk executor');
  if (manifest.executor !== undefined && (!idPattern.test(manifest.executor) || typeof manifest.executor !== 'string' ||
      (executor && manifest.executor !== executor))) throw new Error('The registered executor differs from the desk');
  // Only public connection fields may enter a decision or a browser response.
  const connection = { dedicated: true };
  for (const field of ['topic', 'analyst', 'risk', 'analystInbound', 'riskInbound']) {
    const id = manifest.coordination?.[field];
    if (typeof id !== 'string' || !/^0\.0\.[1-9]\d*$/.test(id)) throw new Error('Invalid desk HCS identity');
    connection[field] = id;
  }
  const roles = [connection.analyst, connection.risk, owner, executor ?? manifest.executor].filter(Boolean);
  if (new Set(roles).size !== roles.length ||
      new Set([connection.topic, connection.analystInbound, connection.riskInbound]).size !== 3) {
    throw new Error('Dedicated desk roles or topics overlap');
  }
  for (const field of ['requestSequence', 'confirmedSequence']) {
    const value = manifest.coordination[field];
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('Invalid desk HCS registration sequence');
    connection[field] = value;
  }
  return connection;
}

// A registry directory contains only public manifests copied by the operator.
function registryFile(directory, owner, vault) {
  if (![owner, vault].every(id => typeof id === 'string' && idPattern.test(id))) throw new Error('Invalid desk scope');
  return join(directory, owner + '--' + vault + '.desk-connection.json');
}

export function deskAgentConnection(owner, vault, executor, file) {
  const directory = process.env.MAKERMIND_DESK_PUBLIC_REGISTRY;
  file ??= directory ? registryFile(directory, owner, vault) : singleManifest();
  if (!file) return shared.coordination;
  if (!executor || !idPattern.test(executor)) throw new Error('Invalid desk executor');
  return checkedConnection(JSON.parse(readFileSync(file, 'utf8')), owner, vault, executor);
}

export function publicDeskRegistrations(directory = process.env.MAKERMIND_DESK_PUBLIC_REGISTRY, file = singleManifest()) {
  const files = directory ? readdirSync(directory).filter(name => name.endsWith('.desk-connection.json')).sort()
    .map(name => join(directory, name)) : file ? [file] : [];
  return files.map(path => {
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    const { owner, vault } = manifest;
    if (directory && path !== registryFile(directory, owner, vault)) throw new Error('Desk registration filename differs from scope');
    const { analyst, risk, topic } = checkedConnection(manifest, owner, vault);
    return { owner, vault, analyst, risk, topic, executor: manifest.executor ?? null };
  });
}

export function readProvisionedRoleKey(prefix, role) {
  if (!['analyst', 'risk'].includes(role)) throw new Error('Choose the Analyst or Risk Officer journal');
  try {
    const raw = JSON.parse(readFileSync(prefix + '.' + role + '-secret.json', 'utf8'));
    if (typeof raw !== 'string' || !/^[0-9a-f]{64}$/i.test(raw)) throw new Error();
    return PrivateKey.fromStringECDSA(raw);
  } catch {
    throw new Error('A private provisioning journal is required for the ' + role + ' role');
  }
}

// Select the journal only from operator configuration. Check the persisted
// decision again when a worker resumes in a newly configured process.
export function deskJournalKey(decision, role, prefix) {
  if (decision.network !== 'hedera:testnet' || decision.coordination?.dedicated !== true) {
    throw new Error('A role journal requires a dedicated Hedera testnet decision');
  }
  const expected = deskAgentConnection(decision.owner, decision.vault, decision.market?.vault?.executor, prefix + '.desk-connection.json');
  if (canonical(expected) !== canonical(decision.coordination)) throw new Error('The journal connection differs from the prepared decision');
  return readProvisionedRoleKey(prefix, role);
}
