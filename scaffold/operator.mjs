// Local entry point for a project generated with Scaffold HBAR.
import { resolve } from 'node:path';
import { example, networks, readProfile, saveProfile } from './operator-profile.mjs';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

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
    const profile = {
      network: await field('network', 'Hedera network', previous?.network ?? 'testnet'),
      owner: await field('owner', 'Your public owner wallet', previous?.owner),
      agentAccount: await field('agent-account', 'Your public agent account', previous?.agentAccount),
      module: await field('module', 'Your agent module', previous?.module ?? example),
    };
    await saveProfile(profile);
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
