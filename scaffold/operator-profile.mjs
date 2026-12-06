import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';

const profilePath = resolve('.makermind/operator.json');
export const networks = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet-public.mirrornode.hedera.com',
};
export const example = 'scaffold/example-agent.mjs';

export const defaultDesk = Object.freeze({ riskModule: '', reserveHbar: '0', replayFeeUsd: '0.012', custodyAccount: '' });

export function units(value, decimals) {
  const [integer, fraction = ''] = value.split('.');
  return BigInt(integer + fraction.padEnd(decimals, '0'));
}

export function isTestnetStarter(profile) {
  return profile.network === 'testnet' && typeof profile.module === 'string' && resolve(profile.module) === resolve(example);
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
  if (profile.desk !== undefined) {
    const { riskModule, reserveHbar, replayFeeUsd, custodyAccount } = profile.desk;
    if (typeof riskModule !== 'string') throw new Error('Enter a local Risk Officer module path or leave it blank.');
    if (typeof reserveHbar !== 'string' || !/^\d{1,10}(?:\.\d{1,8})?$/.test(reserveHbar)) throw new Error('Enter a nonnegative HBAR reserve with at most eight decimal places.');
    if (typeof replayFeeUsd !== 'string' || !/^\d{1,6}(?:\.\d{1,6})?$/.test(replayFeeUsd)) throw new Error('Enter a nonnegative replay fee with at most six decimal places.');
    if (custodyAccount !== '' && (profile.network !== 'testnet' || !/^0\.0\.[1-9]\d{0,18}$/.test(custodyAccount))) throw new Error('Enter a numeric Hedera testnet custody account.');
  }
  return profile;
}

export async function readProfile() {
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

export async function writePreparedProfile(profile) {
  await mkdir(dirname(profilePath), { recursive: true, mode: 0o700 });
  const temp = profilePath + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, profilePath);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function saveProfile(profile) {
  await prepareProfile(profile);
  await writePreparedProfile(profile);
}
