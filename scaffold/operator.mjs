// Local entry point for a project generated with Scaffold HBAR.
import { resolve } from 'node:path';
import { belowReserve } from './reserve-rule.mjs';
import { example, isTestnetStarter, mainnetIdentities, readAccount, readProfile, saveProfile } from './operator-profile.mjs';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

async function setup(args) {
  const { values } = parseArgs({ args, options: {
    owner: { type: 'string' }, 'agent-account': { type: 'string' },
    'ethereum-owner': { type: 'string' }, 'owner-alias': { type: 'string' },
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
    const network = await field('network', 'Hedera network', previous?.network ?? 'testnet');
    const current = previous?.network === network ? previous : null;
    const profile = {
      network,
      owner: await field('owner', 'Your public owner wallet', current?.owner),
      agentAccount: await field('agent-account', network === 'mainnet' ? 'Public Hedera agent / executor account' : 'Your public agent account', current?.agentAccount),
      module: await field('module', 'Your agent module', previous?.module ?? example),
    };
    if (profile.network === 'mainnet') {
      const sameHedera = previous?.network === 'mainnet' && previous.owner.toLowerCase() === profile.owner?.toLowerCase()
        && previous.agentAccount?.toLowerCase() === profile.agentAccount?.toLowerCase();
      const prior = sameHedera ? previous.mainnet : null;
      const ethereumOwner = await field('ethereum-owner', 'Ethereum owner for the optional two-venue pilot', prior?.ethereumOwner ?? '');
      const ownerAlias = ethereumOwner ? await field('owner-alias', 'Hedera owner EVM alias (blank to resolve automatically)', prior?.ownerAlias ?? '') : values['owner-alias'];
      if (ethereumOwner || ownerAlias) profile.mainnet = { ethereumOwner, ownerAlias };
    } else if (values['ethereum-owner'] || values['owner-alias']) throw new Error('Choose mainnet for the two-venue pilot.');
    if (previous?.desk && ['network', 'owner', 'agentAccount'].every(key =>
      (previous[key] ?? '').toLowerCase() === (profile[key] ?? '').toLowerCase())) {
      profile.desk = previous.desk;
    }
    await saveProfile(profile);
    console.log('Saved .makermind/operator.json. Run npm run agent:run to request a recommendation.');
  } finally {
    if (prompts) prompts.close();
  }
}

async function run(profile, accountsOnly = false) {
  if (!profile) throw new Error('Run npm run setup:operator first.');
  const owner = await readAccount(profile.network, profile.owner, 'owner');
  let agent = null;
  if (profile.agentAccount) {
    try {
      agent = await readAccount(profile.network, profile.agentAccount, 'agent');
    } catch (error) {
      if (error.code !== 'AGENT_ADDRESS_NOT_INDEXED' || !isTestnetStarter(profile)) throw error;
    }
  }
  const result = { network: profile.network, owner: owner.accountId, agent: agent?.accountId ?? null,
    ownerBalanceTinybar: owner.balanceTinybar, agentBalanceTinybar: agent?.balanceTinybar ?? null };
  if (profile.mainnet) result.mainnet = mainnetIdentities(profile, owner, agent);
  if (accountsOnly) return result;
  const { propose } = await import(pathToFileURL(resolve(profile.module)).href);
  if (typeof propose !== 'function') throw new Error('Export a propose(context) function from ' + profile.module + '.');
  const context = { network: profile.network, owner, agent, desk: profile.desk };
  const proposal = await propose(structuredClone(context));
  if (!proposal || typeof proposal.action !== 'string' || !proposal.action.trim() ||
      typeof proposal.reason !== 'string' || !proposal.reason.trim()) throw new Error('Return an action and a reason as nonempty strings.');
  result.proposal = { action: proposal.action, reason: proposal.reason };
  if (profile.desk) {
    if (belowReserve(agent?.balanceTinybar ?? 0, profile.desk.reserveHbar)) {
      result.risk = { verdict: 'VETO', reason: 'Agent balance is below the configured HBAR reserve.' };
    } else if (profile.desk.riskModule) {
      try {
        const { review } = await import(pathToFileURL(resolve(profile.desk.riskModule)).href);
        const verdict = await review(structuredClone({ ...context, proposal: result.proposal }));
        if (!['PASS', 'VETO', 'ESCALATE'].includes(verdict?.verdict) || typeof verdict.reason !== 'string' || !verdict.reason.trim()) {
          throw new Error('Invalid review');
        }
        result.risk = { verdict: verdict.verdict, reason: verdict.reason };
      } catch {
        result.risk = { verdict: 'ESCALATE', reason: 'The configured reviewer could not return a valid verdict.' };
      }
    } else {
      result.risk = proposal.action === 'HOLD'
        ? { verdict: 'PASS', reason: 'The HBAR reserve is met and the Analyst proposes no action.' }
        : { verdict: 'ESCALATE', reason: 'The proposed change requires owner review.' };
    }
  }
  return result;
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'setup') await setup(args);
  else if (command === 'run' && !args.length) console.log(JSON.stringify(await run(await readProfile()), null, 2));
  else if (['run-profile', 'check-profile'].includes(command) && process.send && args.length === 1) {
    process.send({ result: await run(JSON.parse(args[0]), command === 'check-profile') });
  }
  else throw new Error('Use npm run setup:operator or npm run agent:run.');
} catch (error) {
  if (process.send) process.send({ error: error.message || 'The agent run failed.', code: error.code });
  else console.error(error.message);
  process.exitCode = 1;
}
