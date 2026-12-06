import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { DECISION_MODELS } from '../packages/decision/decision-models.mjs';
import { directModels } from '../packages/decision/direct-benchmark-models.mjs';

import { catalog, connectionModel } from './provider-catalog.mjs';
export const providers = catalog;
export const models = [
  ...DECISION_MODELS.map(model => ({ ...model, provider: 'opencode' })),
  ...directModels(),
];
export const findModel = (id, connection) => id === 'connected' ? connectionModel(connection) : models.find(model => model.id === id);

export function credential(model) {
  return providers[model.provider].customEndpoint
    ? 'CUSTOM_AI_' + createHash('sha256').update(model.endpoint).digest('hex').toUpperCase()
    : providers[model.provider].variable;
}
const defaultDirectory = process.env.MAKERMIND_OPERATOR_DIR || '.makermind';

async function readEnv(path) {
  try { return parseEnv(await readFile(path, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export async function providerKeys(browserDirectory = process.env.MAKERMIND_BROWSER_DIR) {
  const stored = await readEnv(join(browserDirectory || defaultDirectory, '.env.providers'));
  const env = browserDirectory ? stored : { ...await readEnv('.env'), ...process.env, ...stored };
  const keys = {};
  for (const variable of Object.keys(env)) {
    const name = variable.replace(/_B64$/, '');
    if (!validVariable(name)) continue;
    keys[name] = env[name + '_B64'] ? Buffer.from(env[name + '_B64'], 'base64').toString() : env[name]?.trim();
  }
  return keys;
}

export function validKey(key) {
  return typeof key === 'string' && /^[!-~]{1,8192}$/.test(key);
}

export function roleKey(keys, model, role) {
  const name = credential(model);
  return keys[name + '_' + role.toUpperCase()] || keys[name] || keys[name + (role === 'risk' ? '_ANALYST' : '_RISK')];
}

function validVariable(name) {
  name = name.replace(/_(ANALYST|RISK)$/, '');
  return Object.values(providers).some(provider => provider.variable === name) || /^CUSTOM_AI_[A-F0-9]{64}$/.test(name);
}

export async function saveProviderKeys(updates, directory = defaultDirectory) {
  const privateEnv = join(directory, '.env.providers');
  if (!updates.length) return;
  const stored = await readEnv(privateEnv);
  for (const [variable, key] of updates) {
    if (!validVariable(variable) || !validKey(key)) throw new TypeError('Invalid provider key.');
    delete stored[variable];
    stored[variable + '_B64'] = Buffer.from(key).toString('base64');
  }
  const body = Object.entries(stored).filter(([name]) => validVariable(name.replace(/_B64$/, '')))
    .map(([name, value]) => name + "='" + value + "'\n").join('');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = privateEnv + '.' + randomUUID();
  try {
    await writeFile(temp, body, { mode: 0o600, flag: 'wx' });
    await rename(temp, privateEnv);
  } finally {
    await rm(temp, { force: true });
  }
}
