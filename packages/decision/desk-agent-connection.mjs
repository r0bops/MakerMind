// An optional worker connection is scoped to a single verified testnet owner and vault.
import { PrivateKey } from '@hiero-ledger/sdk';
import { canonical } from './trail.mjs';
import { readFileSync } from 'node:fs';
import shared from './fixtures/hedera-coordination-veto.json' with { type: 'json' };

export function deskAgentConnection(owner, vault, executor, file = process.env.MAKERMIND_DESK_HCS_CONNECTION ||
  (process.env.MAKERMIND_DESK_ROLE_JOURNAL && process.env.MAKERMIND_DESK_ROLE_JOURNAL + '.desk-connection.json')) {
  if (!file) return shared.coordination;
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  if (![owner, vault, executor].every(id => typeof id === 'string' && /^0\.0\.[1-9]\d*$/.test(id)) ||
      manifest.network !== 'hedera:testnet' || manifest.owner !== owner || manifest.vault !== vault) {
    throw new Error('The configured HCS connection belongs to a different desk');
  }
  // Only public connection fields may enter a decision or a browser response.
  const connection = { dedicated: true };
  for (const field of ['topic', 'analyst', 'risk', 'analystInbound', 'riskInbound']) {
    const id = manifest.coordination?.[field];
    if (typeof id !== 'string' || !/^0\.0\.[1-9]\d*$/.test(id)) throw new Error('Invalid desk HCS identity');
    connection[field] = id;
  }
  if (new Set([connection.analyst, connection.risk, owner, executor]).size !== 4 ||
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
