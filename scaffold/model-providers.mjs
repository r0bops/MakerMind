import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { DECISION_MODELS } from '../packages/decision/decision-models.mjs';
import { directModels } from '../packages/decision/direct-benchmark-models.mjs';

export const providers = {
  opencode: { label: 'OpenCode Go', variable: 'OPENCODE_API_KEY' },
  openai: { label: 'OpenAI', variable: 'OPENAI_API_KEY' },
  anthropic: { label: 'Anthropic', variable: 'ANTHROPIC_API_KEY' },
};
export const models = [
  ...DECISION_MODELS.map(model => ({ ...model, provider: 'opencode' })),
  ...directModels(),
];
export const findModel = id => models.find(model => model.id === id);
const privateEnv = '.makermind/.env.providers';

async function readEnv(path) {
  try { return parseEnv(await readFile(path, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export async function providerKeys() {
  const env = { ...await readEnv('.env'), ...process.env, ...await readEnv(privateEnv) };
  return Object.fromEntries(Object.entries(providers).map(([id, provider]) => [id, env[provider.variable]?.trim()]));
}

export function validKey(key) {
  return /^[!-~]{1,2048}$/.test(key) && !key.includes("'");
}

export async function saveProviderKeys(updates) {
  if (!updates.length) return;
  const stored = await readEnv(privateEnv);
  for (const [provider, key] of updates) {
    if (!Object.hasOwn(providers, provider) || !validKey(key)) throw new TypeError('Invalid provider key.');
    stored[providers[provider].variable] = key;
  }
  const body = Object.values(providers).filter(({ variable }) => stored[variable])
    .map(({ variable }) => variable + "='" + stored[variable] + "'\n").join('');
  await mkdir('.makermind', { recursive: true, mode: 0o700 });
  const temp = privateEnv + '.' + randomUUID();
  try {
    await writeFile(temp, body, { mode: 0o600, flag: 'wx' });
    await rename(temp, privateEnv);
  } finally {
    await rm(temp, { force: true });
  }
}
