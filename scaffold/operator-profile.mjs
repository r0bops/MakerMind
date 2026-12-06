import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';

const profilePath = resolve('.makermind/operator.json');
export const networks = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet-public.mirrornode.hedera.com',
};
export const example = 'scaffold/example-agent.mjs';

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

export async function saveProfile(profile) {
  validate(profile);
  const entry = resolve(profile.module);
  if (!(await stat(entry)).isFile()) throw new Error('The agent module must be a file.');
  profile.module = relative(process.cwd(), entry);
  await mkdir(dirname(profilePath), { recursive: true, mode: 0o700 });
  const temp = profilePath + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, profilePath);
  } finally {
    await rm(temp, { force: true });
  }
}
