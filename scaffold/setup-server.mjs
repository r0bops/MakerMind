import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { defaultDesk, example, prepareProfile, readProfile, saveProfile, units, writePreparedProfile } from './operator-profile.mjs';

import { proof, checkSettlement } from './execution-evidence.mjs';
import { browserSession } from './browser-session.mjs';
import { validReserve } from './reserve-rule.mjs';
import { acceptsLocalRequestsWithoutKey, providerGroups } from './provider-catalog.mjs';
import { credential, roleKey, findModel, models, providerKeys, providers, saveProviderKeys, validKey } from './model-providers.mjs';

const port = Number(process.env.MAKERMIND_SETUP_PORT || 4186);
const host = '127.0.0.1:' + port;
const origin = 'http://' + host;
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function documentStart(title, { setup = false, refresh = false, funding = false, agents = false, ownerFunding = false } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="2">' : ''}
<title>${title} · MakerMind</title><link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48"><link rel="icon" href="/icon.svg" type="image/svg+xml" sizes="any"><link rel="stylesheet" href="/setup.css">${setup ? '<script src="/wallet.js" defer></script>' : ''}${agents ? '<script type="module" src="/agents.js"></script>' : ''}${ownerFunding ? '<script type="module" src="/owner-funding.js"></script>' : ''}${funding ? '<script src="/funding.js" defer></script>' : ''}</head>
<body><header><div class="bar">
<a class="wordmark" href="/" aria-label="MakerMind setup home"><img src="/brand.svg" alt="" width="39" height="39"><span>MAKER<strong>MIND</strong></span></a>
<span class="scaffold"><img src="/hedera.svg" alt="" width="20" height="20">Scaffold HBAR</span>
</div></header>`;
}

function sampleButton() {
  return '<form method="post" action="/example" class="sample-form"><div class="wallet-actions"><button type="submit">Try read-only example</button><button type="button" id="import-wallet" aria-haspopup="dialog">Import wallet</button></div><small>Uses a public testnet account. No signup or wallet required.</small></form>';
}

function progress(step) {
  return '<ol class="steps" aria-label="Setup progress">' + ['Wallet', 'Agents', 'Desk'].map((name, index) => {
    const state = index === step ? ' aria-current="step"' : index < step ? ' class="done"' : '';
    return '<li' + state + '>' + name + '</li>';
  }).join('') + '</ol>';
}

function entry(profile) {
  const destination = profile?.desk ? '/desk' : profile?.owner ? '/agents' : '/wallet';
  const label = profile?.desk ? 'Open my desk' : profile?.owner ? 'Continue setup' : 'Set up my desk';
  return documentStart('Liquidity desk') + `<main class="entry"><section>
  <h1>Liquidity <em>desk</em></h1><p>Watch how the agents respond to a market event, or run them with your own Hedera accounts.</p>
  <div class="entry-choices"><a class="choice primary" href="${destination}"><strong>${label} <span aria-hidden="true">→</span></strong><small>${profile?.desk ? 'Your wallets and agents in this browser' : 'Choose wallets, configure agents and review their decisions'}</small></a>
  <a class="choice" href="/desk?mode=depeg&amp;demo=1"><strong>Explore demo desk <span aria-hidden="true">→</span></strong><small>Historical replay · no wallet or API key needed</small></a></div>
  <nav class="entry-links" aria-label="Desk resources"><a href="/execution">View testnet receipt</a>${profile?.owner ? '<a href="/wallet">Edit wallet setup</a>' : ''}</nav></section><img class="entry-art" src="/depth.webp" alt="" width="1200" height="800"></main></body></html>`;
}

function executionPage(check) {
  const { settlement } = proof;
  const steps = [
    ['Analyst proposal', 'Reduce the USDC/tSTOCK position by 60%.', proof.proposal],
    ['Risk Officer verdict', 'Approved within the mandate’s 60% limit.', proof.verdict],
    ['Owner approval', 'The owner signed the exact reduction terms.', proof.approval],
    ['Executor transaction', 'The vault reduced the liquidity of position #493.', settlement.hashscan],
  ];
  return documentStart('Recorded execution') + `<main class="result-page"><section>
    <a href="/">← Setup home</a><p class="notice">Recorded execution · Hedera testnet</p>
    <h1>A 60% liquidity reduction</h1>
    <p>This example used a replayed market signal and settled on SaucerSwap V2 with testnet funds. It belongs to the example vault.</p>
    <ol class="proof-steps">${steps.map(([role, detail, url]) => '<li><a href="' + url + '">' + role + ' ↗</a><span>' + detail + '</span></li>').join('')}</ol>
    <h2>Settlement receipt</h2><p class="receipt-detail">Position #493 · Liquidity units fell from ${Number(settlement.before.liquidity).toLocaleString('en-US')} to ${Number(settlement.after.liquidity).toLocaleString('en-US')}.</p>
    <p><a href="${proof.contract}">Contract result ↗</a> · <a href="${proof.audit}">HCS audit receipt ↗</a></p>
    <a class="next-example" href="/execution?check=1#verification">Check public receipts</a>
    <p id="verification" role="status">${check || ''}</p>
    <a href="/desk?mode=depeg&amp;demo=1">Explore the historical replay →</a></section></main></body></html>`;
}

const modelModule = 'scaffold/model-agents.mjs';
const revision = profile => createHash('sha256').update(JSON.stringify(profile)).digest('hex');
function modelOptions(selected, local, localLabel) {
  const option = (id, label) => '<option value="' + escape(id) + '"' + (selected === id ? ' selected' : '') + '>' + escape(label) + '</option>';
  const groups = Object.entries(providers).filter(([id]) => models.some(model => model.provider === id)).map(([id, provider]) =>
    '<optgroup label="' + provider.label + '">' + models.filter(model => model.provider === id)
      .map(model => option(model.id, model.label)).join('') + '</optgroup>');
  return '<optgroup label="Built-in · no API key">' + option(local, localLabel) + '</optgroup>' +
    '<optgroup label="Bring your own key">' + option('connected', 'Connect an AI model…') + '</optgroup>' + groups.join('') + '<optgroup label="Your code">' + option('custom', 'Custom module') + '</optgroup>';
}

function modelConnectionFields(role, selected, connection = {}, keys) {
  const preset = models.find(model => model.id === selected);
  const active = Boolean(preset || selected === 'connected');
  const provider = connection.provider || '';
  const option = (value, label, chosen) => '<option value="' + escape(value) + '"' + (value === chosen ? ' selected' : '') + '>' + escape(label) + '</option>';
  const options = Object.entries(providerGroups).map(([group, ids]) => '<optgroup label="' + escape(group) + '">' +
    ids.map(id => option(id, providers[id].label, provider)).join('') + '</optgroup>').join('');
  const custom = providers[provider]?.customEndpoint;
  let configured = false;
  if (active) {
    try { configured = Boolean(roleKey(keys, findModel(selected, connection), role)); } catch { /* incomplete form */ }
  }
  return `<fieldset class="model-connection" data-role="${role}" ${active ? '' : 'hidden disabled'}>
  <legend>Model connection</legend>
  <label for="${role}-key">API key</label><input id="${role}-key" name="${role}-key" type="password" autocomplete="new-password" maxlength="8192" spellcheck="false">
  <small class="key-status" role="status">${configured ? 'Saved key available for this provider.' : 'Paste a key to identify its provider.'}</small>
  <div class="connection-config" ${selected === 'connected' ? '' : 'hidden'}>
  <label for="${role}-provider">Provider</label><select id="${role}-provider" name="${role}-provider"><option value="">Select provider</option>${options}</select>
  <fieldset class="endpoint-settings" ${custom ? '' : 'hidden disabled'}><legend>Endpoint settings</legend>
  <label for="${role}-format">API format</label><select id="${role}-format" name="${role}-format">
  ${option('chat', 'OpenAI Chat Completions', connection.format ?? 'chat')}${option('messages', 'Anthropic Messages', connection.format)}</select>
  <label for="${role}-endpoint">Endpoint URL</label><input id="${role}-endpoint" type="url" name="${role}-endpoint" placeholder="https://your-provider.example/v1/chat/completions" value="${escape(connection.endpoint)}">
  <label for="${role}-auth">Key header</label><select id="${role}-auth" name="${role}-auth">
  ${option('bearer', 'Authorization · Bearer', connection.auth ?? 'bearer')}${option('x-api-key', 'x-api-key', connection.auth)}${option('api-key', 'api-key', connection.auth)}</select></fieldset>
  <label for="${role}-model">Model ID</label><input id="${role}-model" name="${role}-model" placeholder="Model ID from your provider" value="${escape(connection.model)}" spellcheck="false">
  </div><small class="destination" aria-live="polite"></small></fieldset>`;
}

async function agentSettings(session, profile, error = '', submitted = profile, edit = '') {
  const desk = submitted.desk ?? defaultDesk;
  const run = [session.latestRun, session.deskRun].find(item => item?.result && !item.sample &&
    item.profile.network === profile.network && item.profile.owner === profile.owner &&
    item.profile.agentAccount === profile.agentAccount &&
    item.profile.mainnet?.ethereumOwner === profile.mainnet?.ethereumOwner && item.profile.mainnet?.ownerAlias === profile.mainnet?.ownerAlias);
  const account = run?.result;
  const balance = account?.agentBalanceTinybar;
  const trial = balance == null ? '' : formatHbar(String(BigInt(balance) + 100000000n));
  const analystCustom = ![example, modelModule].includes(submitted.module);
  const riskCustom = Boolean(desk.riskModule && desk.riskModule !== modelModule);
  const analyst = submitted.module === modelModule ? desk.analystModel ?? 'jev' : analystCustom ? 'custom' : 'starter';
  const risk = desk.riskModule === modelModule ? desk.riskModel ?? 'gemini' : riskCustom ? 'custom' : 'rules';
  const existing = await providerKeys(session.directory);
  return documentStart('Configure agents', { agents: true }) + `<main class="result-page"><form method="post" action="/agents" class="agent-settings">
  ${progress(1)}<h1>Configure agents</h1>
  <p class="hint">Choose who proposes and who reviews. Both roles can run locally without a key.</p>
  <details class="wallet-summary"><summary>Connected wallets · Hedera ${escape(profile.network)}</summary>
  <div class="account-context"><span>Owner · ${escape(account?.owner || profile.owner)}</span>
  <span>Agent · ${escape(account?.agent || profile.agentAccount || 'Owner only')}${balance == null ? '' : ' · ' + formatHbar(balance) + ' ℏ'}</span>
  ${profile.mainnet ? '<span>Ethereum owner · ' + escape(profile.mainnet.ethereumOwner) + '</span>' : ''}
  ${account?.mainnet ? '<span>Verified Hedera alias · ' + escape(account.mainnet.ownerAlias) + '</span>' : ''}</div></details>
  ${profile.network === 'mainnet' ? '<a class="setup-link fund-link" href="/owner-funding">Manage HBAR funding</a>' : ''}
  <input type="hidden" name="revision" value="${revision(profile)}">
  <div class="role-grid"><div class="role-card"><label for="analyst">Analyst</label><small>Checks the position and proposes an action.</small><select id="analyst" name="analyst">
  ${modelOptions(analyst, 'starter', 'Rule-based position check')}</select>${modelConnectionFields('analyst', analyst, desk.analystConnection, existing)}
  <div class="role-actions"><button type="button" data-connect="analyst" ${analyst === 'starter' ? '' : 'hidden'}>Connect API key</button></div>
  </div><div class="role-card risk"><label for="risk">Risk Officer</label><small>Reviews the proposal against your reserve.</small><select id="risk" name="reviewer">
  ${modelOptions(risk, 'rules', 'Rule-based reserve and owner review')}</select>${modelConnectionFields('risk', risk, desk.riskConnection, existing)}
  <div class="role-actions"><button type="button" data-connect="risk" ${risk === 'rules' ? '' : 'hidden'}>Connect API key</button><a class="setup-link" id="edit-reserve" href="#reserve">Adjust reserve rule</a></div>
  </div></div><details id="advanced" ${error || ['custody', 'reserve'].includes(edit) || analystCustom || riskCustom ? 'open' : ''}><summary>Advanced settings</summary>
  <small>Local module paths, custody and risk limits.</small>
  <details id="modules" ${analystCustom || riskCustom ? 'open' : ''}><summary>Custom module paths</summary>
  <label for="analyst-file">Analyst file · exports propose(context)</label><input id="analyst-file" name="module" value="${escape(analystCustom ? submitted.module : '')}">
  <label for="risk-file">Risk file · exports review(context)</label><input id="risk-file" name="riskModule" value="${escape(riskCustom ? desk.riskModule : '')}"></details>
  <h2>Desk settings</h2>
  <small>Use this browser profile with local CLI commands by setting <code>MAKERMIND_OPERATOR_DIR=${escape(session.directory)}</code>.</small>
  <label for="reserve">Minimum agent balance (HBAR)</label><input id="reserve" name="reserveHbar" inputmode="decimal" required value="${escape(desk.reserveHbar)}">
  <small>The Risk Officer vetoes the proposal if the balance falls below this reserve.</small>
  ${balance == null ? '<small>Check an active agent wallet in Wallet setup to preview this rule.</small>' :
    `<div class="reserve-preview" data-balance="${escape(balance)}" data-saved="${escape(profile.desk?.reserveHbar ?? defaultDesk.reserveHbar)}">
    <strong>Preview the reserve rule</strong><small>Last checked balance · ${formatHbar(balance)} ℏ</small>
    <p role="status" id="reserve-outcome"></p><div>${validReserve(trial) ? '<button type="button" id="try-veto" value="' + trial + '">Try a veto</button>' : ''}
    <button type="button" id="restore-reserve">Restore saved reserve</button></div><small>Save to run the agents against a fresh balance.</small></div>`}
  ${profile.network === 'testnet' ? '<label for="custody">LP custody account (optional)</label><input id="custody" name="custodyAccount" placeholder="0.0.…" value="' + escape(desk.custodyAccount) + '"><small>The starter checks this account for SaucerSwap V2 position NFTs. Leave blank to check the owner.</small>' : ''}
  <label for="fee">Quant replay fee per exit (USD)</label><input id="fee" name="replayFeeUsd" inputmode="decimal" required value="${escape(desk.replayFeeUsd)}">
  <small>The deterministic Quant replay deducts this fee for each simulated exit.</small>
  </details><p class="hint">Saving runs the selected agents on public account data. API keys stay in a private local file. Agent execution is disabled.</p>
  ${error ? '<p role="alert">' + escape(error) + '</p>' : ''}
  <button type="submit">Save agents and open desk →</button><nav class="agent-nav" aria-label="Setup navigation"><a class="setup-link back-link" href="/wallet">Wallet setup</a>${profile.desk ? '<a class="setup-link" href="/desk">Return to my desk</a>' : ''}</nav></form></main></body></html>`;
}

function page(profile = {}, message = '', failed = false) {
  const account = '(0\\.0\\.[1-9][0-9]{0,18}|0x[0-9a-fA-F]{40})';
  return documentStart('Operator setup', { setup: true }) + `<main><section class="intro" aria-labelledby="title">${progress(0)}<h1 id="title">Connect <em>your wallets</em></h1>
<p>Connect the wallet that owns your liquidity. Choose a separate account for your agent.</p>
${sampleButton()}
<img class="art" src="/depth.webp" alt="" width="1200" height="800">
</section>
<form method="post" action="/profile" aria-labelledby="settings">
<div class="wallet-heading"><div><h2 id="settings">Wallet setup</h2><p class="hint">Use a Hedera account ID or a public EVM address.</p></div>
${profile.desk ? '<a class="setup-link" href="/desk">Open my desk</a>' : profile.owner ? '<a class="setup-link" href="/agents">Configure saved wallets</a>' : ''}</div>
<div class="row" role="group" aria-labelledby="network-label">
<div><strong id="network-label">Network</strong><small>Where the desk checks your accounts.</small></div>
<div class="networks">
<label><input type="radio" name="network" value="testnet" ${profile.network !== 'mainnet' ? 'checked' : ''}><span>Testnet</span></label>
<label><input type="radio" name="network" value="mainnet" ${profile.network === 'mainnet' ? 'checked' : ''}><span>Mainnet</span></label>
</div></div>
<div class="row"><div><label for="owner">Hedera owner wallet</label><small id="owner-help">Enter a public account or connect your wallet.</small></div>
<div class="control"><input id="owner" name="owner" required pattern="${account}" aria-describedby="owner-help" value="${escape(profile.owner)}" placeholder="0.0.1234 or 0x…" spellcheck="false">
<button type="button" id="connect">Connect wallet</button><small id="wallet-status" role="status"></small></div></div>
<div class="row"><div><label for="agent" id="agent-label">${profile.network === 'mainnet' ? 'Hedera agent / executor account' : 'Agent account'}</label><small id="agent-help">${profile.network === 'mainnet' ? 'For the two-venue pilot, enter the restricted executor’s public account. The owner must be a separate account.' : 'Optional for the testnet starter. You can run it with only the owner’s public account.'}</small></div>
<div class="control"><input id="agent" name="agentAccount" pattern="${account}" aria-describedby="agent-help" value="${escape(profile.agentAccount)}" placeholder="0.0.5678 or 0x…" spellcheck="false">
<button type="button" id="new-agent" aria-haspopup="dialog">Generate EVM wallet</button>
<a class="setup-link" id="hedera-portal" href="https://portal.hedera.com/register/" target="_blank" rel="noreferrer" ${profile.network === 'mainnet' ? 'hidden' : ''}>Create a testnet account on Hedera<span aria-hidden="true">↗</span></a>
<small id="agent-status" role="status"></small></div></div>
<fieldset id="mainnet-pilot" ${profile.network !== 'mainnet' ? 'hidden disabled' : ''}>
<legend>Two-venue mainnet pilot (optional)</legend>
<label for="ethereum-owner">Ethereum owner wallet</label>
<input id="ethereum-owner" name="ethereumOwner" pattern="0x[0-9a-fA-F]{40}" placeholder="0x…" value="${escape(profile.mainnet?.ethereumOwner)}" spellcheck="false" aria-describedby="ethereum-help">
<small id="ethereum-help">Public wallet that will hold the Uniswap position. Leave blank for a Hedera-only desk.</small>
<label for="owner-alias">Hedera owner EVM alias (optional)</label>
<input id="owner-alias" name="ownerAlias" pattern="0x[0-9a-fA-F]{40}" placeholder="Resolve from Hedera" value="${escape(profile.mainnet?.ownerAlias)}" spellcheck="false" aria-describedby="alias-help">
<small id="alias-help">We look up the alias on Hedera mainnet. Enter one to verify it against the owner account.</small>
</fieldset>
${message ? '<p class="notice" role="' + (failed ? 'alert' : 'status') + '">' + escape(message) + '</p>' : ''}
<button type="submit">Check wallets and continue <span aria-hidden="true">→</span></button>
</form></main>
<dialog id="wallet-import" aria-labelledby="import-title">
<h2 id="import-title">Import wallet</h2>
<p class="hint">Choose an encrypted wallet backup or your saved MakerMind operator.json. This fills in the public addresses.</p>
<label for="import-file">Wallet or profile file</label>
<input id="import-file" type="file" accept=".json,application/json">
<div id="import-role" hidden><label for="import-as">Use address as</label>
<select id="import-as"><option value="agent">Agent wallet</option><option value="owner">Owner wallet</option></select></div>
<p id="import-info" role="status"></p>
<div class="wallet-actions dialog-footer"><button type="button" id="cancel-import">Cancel</button><button type="button" disabled id="apply-import">Use wallet details →</button></div>
</dialog>
<dialog id="identity" aria-labelledby="identity-title">
<h2 id="identity-title">Generate agent EVM wallet</h2>
<p class="hint">Create the agent wallet on this device, then download its encrypted backup.</p>
<form id="generate" method="dialog">
<label for="passphrase">Backup password</label>
<input id="passphrase" type="password" minlength="12" required autocomplete="new-password" aria-describedby="password-help">
<small id="password-help">Use at least 12 characters. Keep the password to unlock your backup.</small>
<label for="repeat-password">Confirm password</label>
<input id="repeat-password" type="password" required autocomplete="new-password">
<button type="submit">Generate wallet <span aria-hidden="true">→</span></button>
</form>
<div id="backup" hidden>
<label for="new-address">Agent EVM address (0x…)</label><input id="new-address" readonly>
<p>Download the encrypted JSON before funding. After saving setup, follow the funding instructions for <strong id="fund-network"></strong>. On testnet you can use the official Hedera faucet.</p>
<a id="export-key" class="download">Download keystore and use address</a>
<a id="account-link" target="_blank" rel="noreferrer">View account on HashScan ↗</a>
</div>
<small id="identity-status" role="status"></small>
<button type="button" id="close-identity">Close</button>
</dialog></body></html>`;
}

function startRecommendation(session, profile, id = randomUUID(), sample = false, accountsOnly = false) {
  const run = { id, profile, sample, accountsOnly, pending: true };
  session.latestRun = run;
  const timeout = !accountsOnly && (profile.module === modelModule || profile.desk?.riskModule === modelModule) ? 100000 : 60000;
  try {
    const child = fork(new URL('./operator.mjs', import.meta.url), [accountsOnly ? 'check-profile' : 'run-profile', JSON.stringify(profile)], {
      env: { ...process.env, MAKERMIND_BROWSER_DIR: session.directory, MAKERMIND_OPERATOR_DIR: session.directory },
      execArgv: ['--env-file-if-exists=.env'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      timeout, killSignal: 'SIGKILL',
    });
    child.once('message', message => {
      if (message?.result && (run.accountsOnly || message.result.proposal)) run.result = message.result;
      else {
        run.error = message?.error || 'The module returned no recommendation.';
        run.needsFundingCheck = ['AGENT_ADDRESS_NOT_INDEXED', 'OWNER_ADDRESS_NOT_INDEXED'].includes(message?.code);
        run.fundingRole = message?.code === 'OWNER_ADDRESS_NOT_INDEXED' ? 'owner' : 'agent';
      }
      run.pending = false;
    });
    child.once('error', () => { run.error = 'Could not start the agent process.'; run.pending = false; });
    child.once('exit', (_code, signal) => {
      if (!run.pending) return;
      run.error = signal === 'SIGKILL' ? 'The agent exceeded the ' + timeout / 1000 + '-second limit.' : 'The agent exited before returning a recommendation.';
      run.pending = false;
    });
  } catch {
    run.error = 'Could not start the agent process.';
    run.pending = false;
  }
  return run;
}

function formatHbar(tinybars) {
  const digits = tinybars.padStart(9, '0');
  const fraction = digits.slice(-8).replace(/0+$/, '');
  return digits.slice(0, -8) + (fraction ? '.' + fraction : '');
}

async function replayPage(run, deskRun) {
  const { depegFixture, replayDepeg } = await import('../packages/decision/depeg-replay.mjs');
  const { points, policy } = depegFixture();
  const fee = run.profile.desk?.replayFeeUsd;
  const { actions, end } = replayDepeg(points, fee == null ? policy : { ...policy, assumedGasUsdPerExitMicro: units(fee, 6).toString() });
  const usd = micro => '$' + (Number(micro) / 1_000_000).toFixed(4);
  const steps = actions.map(action => '<li>At $' + escape(Number(action.price).toFixed(4)) +
    ' per USDC, the rule reduced cumulative liquidity exposure by ' + escape(Number(action.totalReductionBps) / 100) + '%.</li>').join('');
  return documentStart('USDC depeg replay') + `<main class="result-page"><section>
<p class="notice">Historical simulation · March 2023</p><h1>USDC depeg replay</h1>
<p class="hint">Recorded Kraken prices drive a simulated LP. Your account balances are separate. Assumed fee per exit: $${escape(fee ?? (Number(policy.assumedGasUsdPerExitMicro) / 1e6))}.</p>
<h2>Policy decisions</h2><ol>${steps}</ol><h2>Final portfolio value</h2>
<dl><dt>Hold starting tokens</dt><dd>${usd(end.hold)}</dd><dt>Keep LP unchanged</dt><dd>${usd(end.staticPosition)}</dd>
<dt>Reduce on warnings</dt><dd>${usd(end.warningPolicy)}</dd></dl>
<a href="${run === deskRun ? '/desk' : '/runs/' + run.id}">Back to agent result</a></section></main></body></html>`;
}

function recommendationPage(run) {
  const { profile, result, pending } = run;
  if (run.needsFundingCheck) {
    const ownerFunding = run.fundingRole === 'owner';
    const recipient = escape(ownerFunding ? profile.owner : profile.agentAccount);
    const network = escape(profile.network);
    const testnet = profile.network === 'testnet';
    const title = ownerFunding ? 'Activate your owner wallet' : 'Fund agent account';
    const instruction = ownerFunding
      ? 'Hedera mainnet has no account record for this address yet. Confirm it matches your owner wallet in MetaMask, then send native HBAR to it from a funded Hedera mainnet account. If you already sent HBAR, wait for indexing. You can also choose an existing funded owner in Wallet setup.'
      : testnet ? 'Open the faucet with your agent address. Complete Hedera’s verification, review the recipient, and request test HBAR.' : 'Send HBAR on Hedera mainnet to activate your new agent address.';
    return documentStart(title, { funding: true }) + `<main class="result-page"><section>
${progress(0)}<p class="notice">Setup saved · Hedera ${network}</p><h1>${title}</h1>
<div class="run-result"><p>${instruction}</p>
<p><code id="recipient" data-network="${network}">${recipient}</code></p>
${testnet ? `<a href="https://portal.hedera.com/faucet?address=${encodeURIComponent(profile.agentAccount)}" target="_blank" rel="noreferrer">Open faucet with agent address ↗</a>` : ownerFunding ? '' : '<a href="/owner-funding">Fund from owner wallet →</a>'}
</div><p role="status" id="funding-status">Waiting for Hedera to index the funded account.</p>
<form class="retry-run" method="post" action="/runs/${run.id}/resume"><button type="submit">${run.accountsOnly ? 'Check wallets and continue' : 'Check account and run agent'}</button></form>
<a href="https://hashscan.io/${network}/account/${recipient}" target="_blank" rel="noreferrer">View address on HashScan ↗</a>
${testnet ? '<p>If the faucet cannot verify eligibility, <a href="https://portal.hedera.com/register/" target="_blank" rel="noreferrer">create a separate testnet account on Hedera</a>, then select Edit setup and enter its public 0.0.… ID under Agent account.</p>' : ''}
<a href="/wallet">Edit setup</a></section></main></body></html>`;
  }
  const content = pending
    ? '<p role="status">' + (run.accountsOnly ? 'Checking your Hedera accounts…' : 'Reading the Hedera accounts and running your agent…') + '</p>'
    : result
      ? run.accountsOnly ? '<p>Wallet check complete. Choose your Analyst, Risk Officer and desk settings next.</p>' : '<h2>' + escape(result.proposal.action) + '</h2><p>' + escape(result.proposal.reason) + '</p>'
      : '<p role="alert">' + escape(run.error) + '</p>';
  return documentStart(run.accountsOnly ? 'Wallet check' : 'Agent recommendation', { refresh: pending }) + `<main class="result-page">
<section aria-labelledby="run-title">${run.sample ? '<a href="/">← Setup home</a>' : progress(run.accountsOnly ? 0 : 1)}<p class="notice">${run.sample ? 'Public read-only example' : 'Setup saved'} · Hedera ${escape(profile.network)}</p>
<h1 id="run-title">${run.accountsOnly ? 'Wallet check' : pending ? 'Running your agent' : result ? 'Agent recommendation' : 'Agent run stopped'}</h1>
<div class="run-result">${content}</div>
<dl><dt>${run.sample ? 'Public example account' : 'Owner'}</dt><dd>${escape(result?.owner ?? profile.owner)}</dd>
${result ? '<dt>Owner balance</dt><dd>' + escape(formatHbar(result.ownerBalanceTinybar)) + ' ℏ</dd>' : ''}
<dt>Agent account</dt><dd>${escape(result?.agent ?? (profile.agentAccount ? profile.agentAccount + (result ? ' · awaiting activation' : '') : 'Read-only · no account needed'))}</dd>
${result?.agentBalanceTinybar != null ? '<dt>Agent balance</dt><dd>' + escape(formatHbar(result.agentBalanceTinybar)) + ' ℏ · <a href="https://hashscan.io/' + escape(profile.network) + '/account/' + escape(result.agent) + '" target="_blank" rel="noreferrer">Verify account ↗</a></dd>' : ''}</dl>
${result && !result.agent && profile.agentAccount ? '<details><summary>Optional testnet funding</summary><a href="https://portal.hedera.com/faucet?address=' + encodeURIComponent(profile.agentAccount) + '" target="_blank" rel="noreferrer">Open Hedera faucet with agent address ↗</a></details>' : ''}
${run.accountsOnly && result ? '<p><a class="next-example" href="/agents">Configure agents →</a></p>' : ''}
${result && !run.accountsOnly ? '<p><a class="next-example" href="/runs/' + run.id + '/replay">Run LP decision replay →</a></p><small>Explore the March 2023 USDC depeg with simulated liquidity.</small>' : ''}
<a href="/wallet">${run.error ? 'Review setup and retry' : 'Back to setup'}</a></section></main></body></html>`;
}

// Load the website only when a configured operator enters the desk.
let dashboard;
async function serveDesk(request, response) {
  if (!dashboard) {
    const project = new URL('../packages/dashboard/', import.meta.url);
    const next = createRequire(new URL('package.json', project))('next');
    process.env.MAKERMIND_SCAFFOLD_DESK = '1';
    const app = next({ dev: true, webpack: true, dir: fileURLToPath(project), hostname: '127.0.0.1', port, httpServer: server });
    dashboard = app.prepare().then(() => app.getRequestHandler()).catch(error => { dashboard = null; throw error; });
  }
  return (await dashboard)(request, response);
}

function operatorState(profile, run) {
  const { desk } = profile;
  return {
    network: profile.network, owner: profile.owner, agent: profile.agentAccount, ethereumOwner: profile.mainnet?.ethereumOwner,
    analyst: profile.module === example ? 'Rule-based position check' : profile.module === modelModule ? findModel(desk.analystModel ?? 'jev', desk.analystConnection)?.label : 'Custom Analyst',
    reviewer: !desk.riskModule ? 'Rule-based reserve and owner review' : desk.riskModule === modelModule ? findModel(desk.riskModel ?? 'gemini', desk.riskConnection)?.label : 'Custom Risk Officer',
    reserve: desk.reserveHbar, custody: desk.custodyAccount, fee: desk.replayFeeUsd,
    pending: Boolean(run?.pending), error: run?.error, result: run?.result,
    funding: run?.needsFundingCheck ? '/runs/' + run.id : null,
    replay: run?.result?.proposal ? '/runs/' + run.id + '/replay' : null,
    revision: revision(profile),
  };
}

const server = createServer(async (request, response) => {
  function send(status, type, body) {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src 'self' https://testnet.mirrornode.hedera.com https://mainnet-public.mirrornode.hedera.com; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
    response.end(body);
  }
  if (request.headers.host !== host) return send(403, 'text/plain', 'Open ' + origin);
  try {
    const redirect = location => { response.writeHead(303, { Location: location, 'Cache-Control': 'no-store' }); response.end(); };
    const pathname = request.url.split('?')[0];
    const sameOriginForm = request.headers.origin === origin &&
      request.headers['content-type']?.split(';')[0] === 'application/x-www-form-urlencoded';
    const createSession = (request.method === 'GET' && pathname === '/wallet') ||
      (request.method === 'POST' && sameOriginForm && ['/profile', '/example'].includes(request.url));
    const session = await browserSession(request, response, 'makermind_desk_' + port, createSession);
    if (request.method === 'GET' && pathname === '/desk-conversation') {
      try {
        const profile = await readProfile(session.directory);
        const { conversationState } = await import('../packages/decision/mainnet-paper-conversation.mjs');
        return send(200, 'application/json', JSON.stringify(await conversationState(session.directory, profile)));
      } catch (error) { return send(400, 'application/json', JSON.stringify({ error: error.message })); }
    }
    if (request.method === 'GET' && pathname === '/desk-paper') {
      const profile = await readProfile(session.directory);
      if (!profile?.desk || profile.network !== 'mainnet') return send(400, 'application/json', JSON.stringify({ error: 'Set up your Hedera mainnet desk first.' }));
      const { readPaper } = await import('./paper-desk.mjs');
      return send(200, 'application/json', JSON.stringify({ book: await readPaper(session.directory, revision(profile)) }));
    }
    if (request.method === 'GET' && ['/desk-portfolio', '/desk-action-preview', '/desk-action-receipt'].includes(pathname)) {
      try {
        const profile = await readProfile(session.directory);
        if (profile?.network !== 'mainnet') return send(400, 'application/json', JSON.stringify({ error: 'Select mainnet in Wallet setup.' }));
        const fields = Object.fromEntries(new URL(request.url, origin).searchParams);
        const { portfolio, portfolioOwner, networksRpc } = await import('../packages/decision/scaffold-portfolio.mjs');
        let result;
        if (pathname === '/desk-portfolio') result = await portfolio(profile, fields.net, fields.vault || '');
        else if (pathname === '/desk-action-receipt') {
          if (!Object.hasOwn(networksRpc, fields.net)) throw new Error('Unsupported receipt network.');
          const { fundingReceipt } = await import('./mainnet-funding.mjs');
          result = await fundingReceipt(fields.hash, networksRpc[fields.net], fields.net === 'hedera' ? '0x127' : '0x1');
        } else {
          const owner = await portfolioOwner(profile, fields.net);
          if (fields.action === 'buy') {
            const { preparePurchase } = await import('../packages/decision/scaffold-purchases.mjs');
            result = await preparePurchase(fields.net, owner, fields.symbol, fields.amount);
          } else if (fields.action === 'open') {
            const { prepareLiquidity } = await import('../packages/decision/scaffold-liquidity.mjs');
            result = await prepareLiquidity(profile, fields.net, owner, fields);
          } else throw new Error('Unknown portfolio action.');
        }
        return send(200, 'application/json', JSON.stringify(result));
      } catch (error) { return send(400, 'application/json', JSON.stringify({ error: error.message })); }
    }
    if (request.method === 'GET' && pathname === '/owner-funding') {
      const profile = await readProfile(session.directory);
      if (profile?.network !== 'mainnet' || !profile.agentAccount) return redirect('/wallet');
      return send(200, 'text/html; charset=utf-8', documentStart('Fund your desk', { ownerFunding: true }) + `<main class="result-page"><section class="agent-settings">
${progress(0)}<h1>Fund your desk</h1><p class="fund-owner">Hedera mainnet · Owner <code>${escape(profile.owner)}</code></p>
<p class="hint">Set each target balance. You’ll see the shortfall before your wallet asks you to sign.</p>
<form id="targets"><label for="agent-target">Agent target (HBAR) · ${escape(profile.agentAccount)}</label>
<input id="agent-target" inputmode="decimal" placeholder="0" value="0" required>
<label for="fund-vault">Deployed vault address (optional)</label><input id="fund-vault" placeholder="0x…" spellcheck="false">
<label for="vault-target">Vault target (HBAR)</label><input id="vault-target" inputmode="decimal" value="0" required>
<button type="submit">Preview funding <span aria-hidden="true">→</span></button></form>
<pre id="fund-preview"></pre><p id="fund-status" role="status"></p>
<button id="fund-authorize" hidden>Authorize transfers in wallet</button><button id="fund-check" hidden>Check pending transfer</button>
<label id="recover-label" hidden>Transaction hash from wallet activity <input id="fund-hash" spellcheck="false"></label>
<button id="fund-retry" hidden>I did not sign or queue this transfer · review retry</button>
<nav class="setup-nav"><a href="/wallet">← Wallet setup</a><a href="/agents">Continue to agents →</a></nav></section></main></body></html>`);
    }
    if (request.method === 'GET' && ['/funding-recipients', '/funding-receipt'].includes(pathname)) {
      try {
        const { fundingPreview, fundingRead, fundingReceipt } = await import('./mainnet-funding.mjs');
        const query = new URL(request.url, origin).searchParams;
        const profile = await readProfile(session.directory);
        if (profile?.network !== 'mainnet') throw new Error('Save a mainnet profile first.');
        const preflight = query.has('role') ? { role: query.get('role'), value: query.get('value'), target: query.get('target'), originalHead: query.get('originalHead') } : null;
        const result = await fundingRead(() => pathname === '/funding-receipt'
          ? fundingReceipt(query.get('hash')) : fundingPreview(profile, query.get('vault') || '', preflight));
        return send(200, 'application/json', JSON.stringify(result));
      } catch (error) {
        const limited = /HTTP 429/.test(error.message);
        return send(limited ? 429 : 400, 'application/json', JSON.stringify({ error: limited
          ? 'Hedera is limiting public reads. Wait a moment and check again.' : error.message }));
      }
    }
    if (request.method === 'GET' && pathname === '/execution') {
      const check = new URL(request.url, origin).searchParams.get('check') === '1' ? await checkSettlement() : '';
      return send(200, 'text/html; charset=utf-8', executionPage(check));
    }
    if (request.method === 'GET' && ['/agents', '/desk', '/operator-state'].includes(pathname)) {
      const query = new URL(request.url, origin).searchParams;
      if (pathname === '/desk' && query.getAll('mode').length === 1 && ['depeg', 'hims'].includes(query.get('mode')) && query.get('demo') === '1') {
        return await serveDesk(request, response);
      }
      const profile = await readProfile(session.directory);
      if (!profile) return pathname === '/operator-state' ? send(401, 'application/json', JSON.stringify({ error: 'Set up a desk in this browser.' })) : redirect('/wallet');
      if (pathname === '/agents') return send(200, 'text/html; charset=utf-8', await agentSettings(session, profile, '', profile, query.get('edit')));
      if (!profile.desk) return redirect('/agents');
      if (pathname === '/desk') return await serveDesk(request, response);
      const run = session.deskRun && revision(profile) === revision(session.deskRun.profile) ? session.deskRun : null;
      return send(200, 'application/json', JSON.stringify(operatorState(profile, run)));
    }
    if (request.method === 'GET' && (pathname === '/api/desk/market' || /^\/_next\/static\/[\w./%~-]+$/.test(pathname) ||
        /^\/logos\/[\w.-]+$/.test(pathname) || /^\/backtests\/(depeg|hims)\.json$/.test(pathname))) {
      if (decodeURIComponent(pathname).split('/').includes('..')) return send(404, 'text/plain', 'Page not found.');
      return await serveDesk(request, response);
    }
    if (request.method === 'GET' && request.url.startsWith('/runs/')) {
      const replay = [session.latestRun, session.deskRun].find(run => run?.result?.proposal && request.url === '/runs/' + run.id + '/replay');
      if (replay) {
        return send(200, 'text/html; charset=utf-8', await replayPage(replay, session.deskRun));
      }
      if (session.latestRun && request.url === '/runs/' + session.latestRun.id) {
        if (session.latestRun.accountsOnly && session.latestRun.result && (session.latestRun.result.agent || !session.latestRun.profile.agentAccount)) return redirect('/agents');
        if (session.latestRun === session.deskRun && !session.deskRun.needsFundingCheck) return redirect('/desk');
        return send(200, 'text/html; charset=utf-8', recommendationPage(session.latestRun));
      }
      return send(404, 'text/html; charset=utf-8', page(await readProfile(session.directory) ?? {}, 'This run is no longer available. Start a new run below.'));
    }
    if (request.method === 'GET' && request.url === '/') return send(200, 'text/html; charset=utf-8', entry(await readProfile(session.directory)));
    if (request.method === 'GET' && ['/wallet', '/?saved'].includes(request.url)) {
      return send(200, 'text/html; charset=utf-8', page(await readProfile(session.directory) ?? {},
        request.url === '/?saved' ? 'Settings saved. You can run the agent below.' : ''));
    }
    const assets = { '/reserve-rule.mjs': ['reserve-rule.mjs', 'text/javascript'], '/setup.css': ['setup.css', 'text/css'], '/agents.js': ['setup-agents.js', 'text/javascript'], '/provider-catalog.mjs': ['provider-catalog.mjs', 'text/javascript'], '/wallet.js': ['setup-wallet.js', 'text/javascript'],
      '/owner-funding.js': ['setup-owner-funding.js', 'text/javascript'],
      '/funding.js': ['setup-funding.js', 'text/javascript'],
      '/ethers.js': ['../packages/decision/node_modules/ethers/dist/ethers.min.js', 'text/javascript'],
      '/favicon.ico': ['assets/favicon.ico', 'image/x-icon'],
      '/icon.svg': ['../packages/dashboard/app/icon.svg', 'image/svg+xml'],
      '/brand.svg': ['../packages/dashboard/app/icon.svg', 'image/svg+xml'],
      '/hedera.svg': ['../packages/dashboard/public/logos/hedera.svg', 'image/svg+xml'],
      '/depth.webp': ['assets/liquidity-depth.webp', 'image/webp'] };
    if (request.method === 'GET' && Object.hasOwn(assets, pathname)) {
      const [file, type] = assets[pathname];
      return send(200, type, await readFile(new URL(file, import.meta.url)));
    }
    const sample = request.url === '/example';
    const resume = session.latestRun && request.url === '/runs/' + session.latestRun.id + '/resume';
    if (request.method !== 'POST' || (!['/desk/refresh','/desk-paper','/desk-conversation','/agents','/profile'].includes(request.url) && !resume && !sample)) return send(404, 'text/plain', 'Page not found.');
    if (!sameOriginForm) {
      return send(403, 'text/plain', 'Save the form from ' + origin);
    }
    if (sample) {
      if (session.saving || session.latestRun?.pending) return send(409, 'text/html; charset=utf-8', page(await readProfile(session.directory) ?? {}, 'Another run is in progress. Try again when it finishes.', true));
      const run = startRecommendation(session, { network: 'testnet', owner: '0.0.11720073', agentAccount: '', module: example }, randomUUID(), true);
      response.writeHead(303, { Location: '/runs/' + run.id, 'Cache-Control': 'no-store' });
      return response.end();
    }
    if (resume) {
      if (session.saving) return send(409, 'text/plain', 'Another setup is being saved.');
      if (session.latestRun.needsFundingCheck) {
        const wasDesk = session.latestRun === session.deskRun;
        const retried = startRecommendation(session, session.latestRun.profile, session.latestRun.id, session.latestRun.sample, session.latestRun.accountsOnly);
        if (wasDesk) session.deskRun = retried;
      }
      response.writeHead(303, { Location: '/runs/' + session.latestRun.id, 'Cache-Control': 'no-store' });
      return response.end();
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 131072) return send(413, 'text/plain', 'Form exceeds the size limit.');
      chunks.push(chunk);
    }
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    if (session.saving || session.latestRun?.pending) return send(409, 'text/plain', 'Another run is in progress. Try again after it finishes.');
    session.saving = true;
    try {
      const previous = await readProfile(session.directory);
      if (request.url === '/desk-conversation') {
        try {
          if (!previous?.desk || previous.network !== 'mainnet' || revision(previous) !== form.get('revision')) throw Error('Reload the saved mainnet desk.');
          const { conversationState, publishConversation } = await import('../packages/decision/mainnet-paper-conversation.mjs');
          if (form.get('action') === 'prepare') return send(200, 'application/json', JSON.stringify(await conversationState(session.directory, previous, true)));
          if (form.get('action') !== 'publish') throw Error('Unknown conversation action.');
          const { readPaper } = await import('./paper-desk.mjs');
          const book = await readPaper(session.directory, revision(previous));
          const proof = await publishConversation(session.directory, previous, book, form.get('decision'));
          return send(200, 'application/json', JSON.stringify({ proof }));
        } catch (error) { return send(400, 'application/json', JSON.stringify({ error: error.message })); }
      }
      if (request.url === '/desk-paper') {
        try {
          if (!previous?.desk || previous.network !== 'mainnet') throw new Error('Set up your Hedera mainnet desk first.');
          const rev = revision(previous);
          if (form.get('revision') !== rev) throw new Error('The saved profile changed. Reload your desk.');
          const { readPaper, savePaper, startPaper, advancePaper } = await import('./paper-desk.mjs');
          const prior = await readPaper(session.directory, rev);
          if ((prior?.id || '') !== form.get('book')) return send(409, 'application/json', JSON.stringify({ error: 'Another tab updated this paper session.', book: prior }));
          if (form.get('action') === 'step' && prior && request.headers.accept === 'application/x-ndjson') {
            response.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
            const emit = event => { if (!response.destroyed) response.write(JSON.stringify(event) + '\n'); };
            try {
              const book = await advancePaper(prior, form.get('scenario'), previous, session.directory, undefined, emit);
              await savePaper(session.directory, book);
              const row = book.history.at(-1);
              emit({ role: 'Executor', status: row.filled ? 'Paper fill' : 'No fill', detail: row.filled
                ? row.usdcChange.toFixed(6) + ' USDC · ' + row.wethChange.toFixed(8) + ' WETH'
                : 'Paper balances carried forward.' });
              emit({ book });
            } catch (error) { emit({ error: error.message }); }
            return response.end();
          }
          let book;
          if (form.get('action') === 'snapshot') book = await startPaper(previous, rev);
          else if (form.get('action') === 'step' && prior) book = await advancePaper(prior, form.get('scenario'), previous, session.directory);
          else throw new Error('Copy your wallet balances before running a paper step.');
          await savePaper(session.directory, book);
          return send(200, 'application/json', JSON.stringify({ book }));
        } catch (error) { return send(400, 'application/json', JSON.stringify({ error: error.message })); }
      }
      if (request.url === '/desk/refresh') {
        if (!previous?.desk) return redirect('/agents');
        if (form.get('revision') !== revision(previous)) return redirect('/desk');
        session.deskRun = startRecommendation(session, previous);
        return redirect('/desk');
      }
      if (request.url === '/agents') {
        if (!previous) return redirect('/');
        if (form.get('revision') !== revision(previous)) return send(409, 'text/html; charset=utf-8', await agentSettings(session, previous, 'Wallet or settings changed. Review this profile before saving.'));
        const desk = Object.fromEntries(Object.keys(defaultDesk).map(key => [key, (form.get(key) ?? '').trim()]));
        const analyst = form.get('analyst') === 'model' ? 'jev' : form.get('analyst');
        const reviewer = form.get('reviewer') === 'model' ? 'gemini' : form.get('reviewer');
        const connections = {};
        const updates = new Map();
        // Accept credentials from older setup pages that may still be open.
        for (const [id, provider] of Object.entries(providers)) {
          const key = form.get('key-' + id)?.trim();
          if (provider.variable && key) updates.set(provider.variable, key);
        }
        function resolveRole(role, selection) {
          if (selection === 'connected') {
            const provider = form.get(role + '-provider');
            const connection = { provider, model: form.get(role + '-model')?.trim(),
              ...(Object.hasOwn(providers, provider) && providers[provider].customEndpoint ? {
                endpoint: form.get(role + '-endpoint')?.trim(), format: form.get(role + '-format') ?? 'chat',
                auth: form.get(role + '-auth') ?? 'bearer',
              } : {}) };
            connections[role + 'Connection'] = connection;
          }
          const model = findModel(selection, connections[role + 'Connection']);
          if (model) {
            const key = form.get(role + '-key')?.trim();
            if (key) {
              const name = credential(model) + '_' + role.toUpperCase();
              updates.set(name, key);
            }
          }
          return model;
        }
        let analystModel, riskModel;
        try {
          analystModel = resolveRole('analyst', analyst);
          riskModel = resolveRole('risk', reviewer);
        } catch (error) {
          return send(400, 'text/html; charset=utf-8', await agentSettings(session, previous, error.message, { ...previous,
            module: analyst === 'starter' ? example : analyst === 'custom' ? form.get('module') : modelModule,
            desk: { ...desk, ...connections, analystModel: analyst, riskModel: reviewer,
              riskModule: reviewer === 'rules' ? '' : reviewer === 'custom' ? desk.riskModule : modelModule } }));
        }
        Object.assign(desk, connections);
        if ((!analystModel && !['starter', 'custom'].includes(analyst)) ||
            (!riskModel && !['rules', 'custom'].includes(reviewer)) ||
            (reviewer === 'custom' && !desk.riskModule)) {
          return send(400, 'text/html; charset=utf-8', await agentSettings(session, previous, 'Choose both roles and provide a file for each custom module.'));
        }
        desk.riskModule = riskModel ? modelModule : reviewer === 'custom' ? desk.riskModule : '';
        if (analystModel) desk.analystModel = analyst;
        if (riskModel) desk.riskModel = reviewer;
        const module = analystModel ? modelModule : analyst === 'custom' ? (form.get('module') ?? '').trim() : example;
        const profile = { ...previous, module, desk };
        const existing = { ...await providerKeys(session.directory), ...Object.fromEntries(updates) };
        const missing = [analystModel, riskModel].find((model, index) => model && !roleKey(existing, model, index ? 'risk' : 'analyst') && !acceptsLocalRequestsWithoutKey(model));
        if (missing || [...updates].some(([, key]) => !validKey(key))) {
          const message = missing ? 'Add the ' + providers[missing.provider].label + ' API key or select a built-in agent.' : 'Enter a valid single-line API key.';
          return send(400, 'text/html; charset=utf-8', await agentSettings(session, previous, message, profile));
        }
        try {
          await prepareProfile(profile);
          await saveProviderKeys([...updates], session.directory);
          await writePreparedProfile(profile, session.directory);
        } catch (error) {
          return send(400, 'text/html; charset=utf-8', await agentSettings(session, previous,
            error.code === 'ENOENT' ? 'Check the path to the Analyst and Risk Officer files.' : error.message, profile));
        }
        session.deskRun = startRecommendation(session, profile);
        return redirect('/desk');
      }
      const wallet = Object.fromEntries(['network', 'owner', 'agentAccount'].map(key => [key, (form.get(key) ?? '').trim()]));
      const sameWallet = previous && Object.keys(wallet).every(key => wallet[key].toLowerCase() === String(previous[key] ?? '').toLowerCase());
      const profile = { ...(sameWallet ? previous : { module: example }), ...wallet };
      const ethereumOwner = (form.get('ethereumOwner') ?? '').trim();
      const ownerAlias = (form.get('ownerAlias') ?? '').trim();
      if (wallet.network === 'mainnet' && (ethereumOwner || ownerAlias)) profile.mainnet = { ethereumOwner, ownerAlias };
      else delete profile.mainnet;
      try { await saveProfile(profile, session.directory); } catch (error) {
        return send(400, 'text/html; charset=utf-8', page(profile, error.message, true));
      }
      const run = startRecommendation(session, profile, randomUUID(), false, true);
      return redirect('/runs/' + run.id);
    } finally { session.saving = false; }
  } catch {
    send(500, 'text/plain', 'Could not read or save the local operator settings.');
  }
});
server.on('error', error => { console.error('Browser setup:', error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log('Open ' + origin + '/ to configure this project.'));
