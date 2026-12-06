import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';

import { validReserve } from './reserve-rule.mjs';
export { units } from './reserve-rule.mjs';

const operatorDirectory = process.env.MAKERMIND_OPERATOR_DIR || '.makermind';
export const networks = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet-public.mirrornode.hedera.com',
};
export const example = 'scaffold/example-agent.mjs';

export const defaultDesk = Object.freeze({ riskModule: '', reserveHbar: '0', replayFeeUsd: '0.012', custodyAccount: '' });

export function isTestnetStarter(profile) {
  return profile.network === 'testnet' && typeof profile.module === 'string' && resolve(profile.module) === resolve(example);
}

// Resolve ethers from the decision package in both a checkout and a generated project.
const decisionRequire = createRequire(new URL('../packages/decision/package.json', import.meta.url));
function evmAddress(value, label) {
  const { getAddress, ZeroAddress } = decisionRequire('ethers');
  if (typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)) {
    try {
      const address = getAddress(value);
      if (address !== ZeroAddress) return address;
    } catch { /* report the field below */ }
  }
  throw new Error('Enter a valid nonzero EVM address for ' + label + '.');
}

function validate(profile) {
  if (!Object.hasOwn(networks, profile.network)) throw new Error('Choose testnet or mainnet.');
  for (const key of ['owner', 'agentAccount']) {
    if (key === 'agentAccount' && !profile[key] && isTestnetStarter(profile)) continue;
    if (!/^(?:0\.0\.[1-9]\d{0,18}|0x[\da-fA-F]{40})$/.test(profile[key] ?? '')) {
      throw new Error('Enter a public Hedera account ID or EVM address for ' + key + '.');
    }
  }
  if (typeof profile.module !== 'string' || !profile.module.trim()) throw new Error('Enter the path to your agent module.');
  if (profile.mainnet !== undefined) {
    if (profile.network !== 'mainnet') throw new Error('The mainnet pilot requires a mainnet profile.');
    evmAddress(profile.mainnet?.ethereumOwner, 'the Ethereum owner');
    if (profile.mainnet.ownerAlias) evmAddress(profile.mainnet.ownerAlias, 'the Hedera owner alias');
    if (profile.owner.toLowerCase() === profile.agentAccount.toLowerCase()) throw new Error('Use a separate Hedera executor account.');
  }
  if (profile.desk !== undefined) {
    const { riskModule, reserveHbar, replayFeeUsd, custodyAccount } = profile.desk;
    if (typeof riskModule !== 'string') throw new Error('Enter a local Risk Officer module path or leave it blank.');
    if (!validReserve(reserveHbar)) throw new Error('Enter a nonnegative HBAR reserve with at most eight decimal places.');
    if (typeof replayFeeUsd !== 'string' || !/^\d{1,6}(?:\.\d{1,6})?$/.test(replayFeeUsd)) throw new Error('Enter a nonnegative replay fee with at most six decimal places.');
    if (custodyAccount !== '' && (profile.network !== 'testnet' || !/^0\.0\.[1-9]\d{0,18}$/.test(custodyAccount))) throw new Error('Enter a numeric Hedera testnet custody account.');
  }
  return profile;
}

export async function readProfile(directory = operatorDirectory) {
  if (!directory) return null;
  const profilePath = resolve(directory, 'operator.json');
  try {
    return validate(JSON.parse(await readFile(profilePath, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function prepareProfile(profile) {
  validate(profile);
  const entry = resolve(profile.module);
  if (!(await stat(entry)).isFile()) throw new Error('The agent module must be a file.');
  if (profile.desk?.riskModule) {
    const reviewer = resolve(profile.desk.riskModule);
    if (!(await stat(reviewer)).isFile()) throw new Error('The Risk Officer module must be a file.');
    profile.desk.riskModule = relative(process.cwd(), reviewer);
  }
  profile.module = relative(process.cwd(), entry);
}

export async function writePreparedProfile(profile, directory = operatorDirectory) {
  const profilePath = resolve(directory, 'operator.json');
  await mkdir(dirname(profilePath), { recursive: true, mode: 0o700 });
  const temp = profilePath + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, profilePath);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function saveProfile(profile, directory = operatorDirectory) {
  await prepareProfile(profile);
  await writePreparedProfile(profile, directory);
}

export async function readAccount(network, id, role) {
  const url = networks[network] + '/api/v1/accounts/' + encodeURIComponent(id);
  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (response.status === 404) {
    const error = new Error('The ' + role + ' account ' + id + ' was not found on ' + network + '. Check the network and address.');
    if (role === 'owner' && network === 'mainnet' && /^0x[0-9a-f]{40}$/i.test(id) && !/^0x0{24}/i.test(id)) {
      error.code = 'OWNER_ADDRESS_NOT_INDEXED';
      error.message += ' For a new owner wallet, receive native HBAR on Hedera mainnet, then check again.';
    } else if (role === 'agent' && /^0x[0-9a-f]{40}$/i.test(id)) {
      error.code = 'AGENT_ADDRESS_NOT_INDEXED';
      error.message += ' For a new wallet, send HBAR to this address on the selected network and allow time for indexing.';
    }
    throw error;
  }
  if (response.status === 400) throw new Error('Hedera could not read the ' + role + ' identifier. Check the address or account number on ' + network + '.');
  if (!response.ok) throw new Error('Could not read the ' + role + ' account ' + id + ' on ' + network + ' (HTTP ' + response.status + ').');
  const record = await response.json();
  if (record.deleted !== false || !record.account ||
      ![record.account, record.evm_address?.toLowerCase()].includes(id.toLowerCase()) ||
      !Number.isSafeInteger(record.balance?.balance) || record.balance.balance < 0) {
    throw new Error('Could not verify the active account and its balance for ' + id + '.');
  }
  return { accountId: record.account, address: record.evm_address, balanceTinybar: String(record.balance.balance),
    observedAt: record.balance.timestamp, source: url };
}

export function mainnetIdentities(profile, owner, executor) {
  validate(profile);
  if (!profile.mainnet) throw new Error('Configure the mainnet pilot in the scaffold wallet setup.');
  const ownerAlias = evmAddress(owner.address, 'the registered Hedera owner');
  const executorAlias = evmAddress(executor.address, 'the registered Hedera executor');
  if (owner.accountId === executor.accountId || ownerAlias === executorAlias) throw new Error('Use a separate Hedera executor account.');
  if (profile.mainnet.ownerAlias && evmAddress(profile.mainnet.ownerAlias, 'the Hedera owner alias') !== ownerAlias)
    throw new Error('The supplied Hedera owner alias differs from the mainnet account record.');
  return { ownerId: owner.accountId, ownerAlias, executorId: executor.accountId, executorAlias,
    ethereumOwner: evmAddress(profile.mainnet.ethereumOwner, 'the Ethereum owner') };
}

export async function readPilotIdentities() {
  const profile = await readProfile();
  if (!profile?.mainnet) throw new Error('Open the scaffold wallet setup, select Mainnet and enter the Ethereum owner.');
  const [owner, executor] = await Promise.all([
    readAccount('mainnet', profile.owner, 'owner'), readAccount('mainnet', profile.agentAccount, 'executor'),
  ]);
  return mainnetIdentities(profile, owner, executor);
}

// Wallets come from the operator profile. An optional action file supplies only position terms.
export function pilotConfig(identities, terms) {
  const { ownerAlias, executorAlias, ethereumOwner } = identities;
  function match(value, expected, role) {
    if (value !== undefined && evmAddress(value, role) !== expected) throw new Error('Action file conflicts with the saved ' + role + '.');
  }
  match(terms.hedera?.owner, ownerAlias, 'Hedera owner');
  match(terms.hedera?.executor, executorAlias, 'Hedera executor');
  match(terms.ethereum?.owner, ethereumOwner, 'Ethereum owner');
  return { ...terms, hedera: { ...terms.hedera, owner: ownerAlias, executor: executorAlias },
    ...(terms.ethereum ? { ethereum: { ...terms.ethereum, owner: ethereumOwner } } : {}) };
}
