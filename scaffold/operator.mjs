// Local entry point for a project generated with Scaffold HBAR.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const profilePath = resolve('.makermind/operator.json');
const networks = {
  testnet: 'https://testnet.mirrornode.hedera.com',
  mainnet: 'https://mainnet-public.mirrornode.hedera.com',
};
const example = 'scaffold/example-agent.mjs';

function validate(profile) {
  if (!Object.hasOwn(networks, profile.network)) throw new Error('Choose testnet or mainnet.');
  for (const key of ['owner', 'agentAccount']) {
    if (!/^(?:0\.0\.[1-9]\d{0,18}|0x[\da-fA-F]{40})$/.test(profile[key] ?? '')) {
      throw new Error('Enter a public Hedera account ID or EVM address for ' + key + '.');
    }
  }
  if (typeof profile.module !== 'string' || !profile.module.trim()) throw new Error('Enter the path to your agent module.');
  return profile;
}

async function readProfile() {
  try {
    return validate(JSON.parse(await readFile(profilePath, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function setup(args) {
  const { values } = parseArgs({ args, options: {
    owner: { type: 'string' }, 'agent-account': { type: 'string' },
    module: { type: 'string' }, network: { type: 'string' },
  } });
  const previous = await readProfile();
  const prompts = process.stdin.isTTY && createInterface({ input: process.stdin, output: process.stdout });
  async function field(key, label, fallback) {
    if (values[key] !== undefined) return values[key].trim();
    if (!prompts) return fallback;
    const answer = await prompts.question(label + (fallback ? ' [' + fallback + ']' : '') + ': ');
    return answer.trim() || fallback;
  }
  try {
    const profile = validate({
      network: await field('network', 'Hedera network', previous?.network ?? 'testnet'),
      owner: await field('owner', 'Your public owner wallet', previous?.owner),
      agentAccount: await field('agent-account', 'Your public agent account', previous?.agentAccount),
      module: await field('module', 'Your agent module', previous?.module ?? example),
    });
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
    console.log('Saved .makermind/operator.json. Run npm run agent:run to request a recommendation.');
  } finally {
    if (prompts) prompts.close();
  }
}

async function readAccount(network, id) {
  const url = networks[network] + '/api/v1/accounts/' + encodeURIComponent(id);
  const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('Could not read ' + id + ' on ' + network + ' (HTTP ' + response.status + ').');
  const record = await response.json();
  if (record.deleted !== false || !record.account ||
      ![record.account, record.evm_address?.toLowerCase()].includes(id.toLowerCase()) ||
      !Number.isSafeInteger(record.balance?.balance) || record.balance.balance < 0) {
    throw new Error('Could not verify the active account and its balance for ' + id + '.');
  }
  return { accountId: record.account, address: record.evm_address, balanceTinybar: String(record.balance.balance),
    observedAt: record.balance.timestamp, source: url };
}

async function run() {
  const profile = await readProfile();
  if (!profile) throw new Error('Run npm run setup:operator first.');
  const { propose } = await import(pathToFileURL(resolve(profile.module)).href);
  if (typeof propose !== 'function') throw new Error('Export a propose(context) function from ' + profile.module + '.');
  const [owner, agent] = await Promise.all([readAccount(profile.network, profile.owner), readAccount(profile.network, profile.agentAccount)]);
  const context = { network: profile.network, owner, agent };
  const proposal = await propose(context);
  if (!proposal || typeof proposal.action !== 'string' || !proposal.action.trim() ||
      typeof proposal.reason !== 'string' || !proposal.reason.trim()) throw new Error('Return an action and a reason as nonempty strings.');
  console.log(JSON.stringify({ network: profile.network, owner: owner.accountId, agent: agent.accountId,
    proposal: { action: proposal.action, reason: proposal.reason } }, null, 2));
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'setup') await setup(args);
  else if (command === 'run' && !args.length) await run();
  else throw new Error('Use npm run setup:operator or npm run agent:run.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
