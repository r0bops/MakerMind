import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { example, readProfile, saveProfile } from './operator-profile.mjs';

const port = Number(process.env.MAKERMIND_SETUP_PORT || 4186);
const host = '127.0.0.1:' + port;
const origin = 'http://' + host;
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function documentStart(title, { setup = false, refresh = false, funding = false } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="2">' : ''}
<title>${title} · MakerMind</title><link rel="icon" href="/brand.svg"><link rel="stylesheet" href="/setup.css">${setup ? '<script src="/wallet.js" defer></script>' : ''}${funding ? '<script src="/funding.js" defer></script>' : ''}</head>
<body><header><div class="bar">
<a class="wordmark" href="/" aria-label="MakerMind setup home"><img src="/brand.svg" alt="" width="39" height="39"><span>MAKER<strong>MIND</strong></span></a>
<span class="scaffold"><img src="/hedera.svg" alt="" width="20" height="20">Scaffold HBAR</span>
</div></header>`;
}

function sampleButton() {
  return '<form method="post" action="/example" class="sample-form"><button type="submit">Try read-only example</button><small>Uses a public testnet account. No signup or wallet required.</small></form>';
}

function page(profile = {}, message = '', failed = false) {
  const account = '(0\\.0\\.[1-9][0-9]{0,18}|0x[0-9a-fA-F]{40})';
  return documentStart('Operator setup', { setup: true }) + `<main><section class="intro" aria-labelledby="title"><h1 id="title">Set up <em>your agent</em></h1>
<p>Choose the Hedera accounts your agent will read and the module that makes its recommendations.</p>
${sampleButton()}
<img class="art" src="/depth.webp" alt="" width="1200" height="800">
</section>
<form method="post" action="/profile" aria-labelledby="settings">
<h2 id="settings">Operator setup</h2><p class="hint">Configure the accounts and code for this project.</p>
<div class="row" role="group" aria-labelledby="network-label">
<div><strong id="network-label">Network</strong><small>Where your agent reads market data.</small></div>
<div class="networks">
<label><input type="radio" name="network" value="testnet" ${profile.network !== 'mainnet' ? 'checked' : ''}><span>Testnet</span></label>
<label><input type="radio" name="network" value="mainnet" ${profile.network === 'mainnet' ? 'checked' : ''}><span>Mainnet</span></label>
</div></div>
<div class="row"><div><label for="owner">Owner wallet</label><small id="owner-help">Enter a public account or connect your wallet.</small></div>
<div class="control"><input id="owner" name="owner" required pattern="${account}" aria-describedby="owner-help" value="${escape(profile.owner)}" placeholder="0.0.1234 or 0x…" spellcheck="false">
<button type="button" id="connect">Connect wallet</button><small id="wallet-status" role="status"></small></div></div>
<div class="row"><div><label for="agent">Agent account</label><small id="agent-help">Optional for the testnet starter. You can run it with only the owner’s public account.</small></div>
<div class="control"><input id="agent" name="agentAccount" pattern="${account}" aria-describedby="agent-help" value="${escape(profile.agentAccount)}" placeholder="0.0.5678 or 0x…" spellcheck="false">
<button type="button" id="new-agent" aria-haspopup="dialog">Generate EVM wallet</button>
<a id="hedera-portal" href="https://portal.hedera.com/register/" target="_blank" rel="noreferrer" ${profile.network === 'mainnet' ? 'hidden' : ''}>Create a testnet account on Hedera ↗</a>
<small id="agent-status" role="status"></small></div></div>
<div class="row"><div><label for="module">Agent module</label><small id="module-help">Local JavaScript file that exports <code>propose(context)</code>.</small></div>
<input id="module" name="module" required aria-describedby="module-help" value="${escape(profile.module ?? example)}" spellcheck="false"></div>
${message ? '<p class="notice" role="' + (failed ? 'alert' : 'status') + '">' + escape(message) + '</p>' : ''}
<button type="submit">Save and run agent <span aria-hidden="true">→</span></button>
</form></main>
<dialog id="identity" aria-labelledby="identity-title">
<h2 id="identity-title">Generate agent EVM wallet</h2>
<p class="hint">Generate a wallet on this device and export its encrypted keystore.</p>
<form id="generate" method="dialog">
<label for="passphrase">Backup password</label>
<input id="passphrase" type="password" minlength="12" required autocomplete="new-password" aria-describedby="password-help">
<small id="password-help">Use at least 12 characters. Keep the password to unlock your backup.</small>
<label for="repeat-password">Confirm password</label>
<input id="repeat-password" type="password" required autocomplete="new-password">
<button type="submit">Generate wallet</button>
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

// Keep the latest run in this local server. Reloading the result only reads its status.
let latestRun;
let saving = false;

function startRecommendation(profile, id = randomUUID(), sample = false) {
  const run = { id, profile, sample, pending: true };
  latestRun = run;
  try {
    const child = fork(new URL('./operator.mjs', import.meta.url), ['run-profile', JSON.stringify(profile)], {
      execArgv: ['--env-file-if-exists=.env'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      timeout: 60000, killSignal: 'SIGKILL',
    });
    child.once('message', message => {
      if (message?.result?.proposal) run.result = message.result;
      else {
        run.error = message?.error || 'The module returned no recommendation.';
        run.needsFundingCheck = message?.code === 'AGENT_ADDRESS_NOT_INDEXED';
      }
      run.pending = false;
    });
    child.once('error', () => { run.error = 'Could not start the agent process.'; run.pending = false; });
    child.once('exit', (_code, signal) => {
      if (!run.pending) return;
      run.error = signal === 'SIGKILL' ? 'The agent exceeded the 60-second limit.' : 'The agent exited before returning a recommendation.';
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

async function replayPage(run) {
  const { depegFixture, replayDepeg } = await import('../packages/decision/depeg-replay.mjs');
  const { points, policy } = depegFixture();
  const { actions, end } = replayDepeg(points, policy);
  const usd = micro => '$' + (Number(micro) / 1_000_000).toFixed(4);
  const steps = actions.map(action => '<li>At $' + escape(Number(action.price).toFixed(4)) +
    ' per USDC, the rule reduced cumulative liquidity exposure by ' + escape(Number(action.totalReductionBps) / 100) + '%.</li>').join('');
  return documentStart('USDC depeg replay') + `<main class="result-page"><section>
<p class="notice">Historical simulation · March 2023</p><h1>USDC depeg replay</h1>
<p class="hint">Recorded Kraken prices drive a simulated LP. Your account balances are separate.</p>
<h2>Policy decisions</h2><ol>${steps}</ol><h2>Final portfolio value</h2>
<dl><dt>Hold starting tokens</dt><dd>${usd(end.hold)}</dd><dt>Keep LP unchanged</dt><dd>${usd(end.staticPosition)}</dd>
<dt>Reduce on warnings</dt><dd>${usd(end.warningPolicy)}</dd></dl>
<a href="/runs/${run.id}">Back to agent result</a></section></main></body></html>`;
}

function recommendationPage(run) {
  const { profile, result, pending } = run;
  if (run.needsFundingCheck) {
    const recipient = escape(profile.agentAccount);
    const network = escape(profile.network);
    const testnet = profile.network === 'testnet';
    return documentStart('Fund agent account', { funding: testnet }) + `<main class="result-page"><section>
<p class="notice">Setup saved · Hedera ${network}</p><h1>Fund agent account</h1>
<div class="run-result"><p>${testnet ? 'Open the faucet with your agent address. Complete Hedera’s verification, review the recipient, and request test HBAR.' : 'Send HBAR on Hedera mainnet to activate your new agent address.'}</p>
<p><code id="recipient">${recipient}</code></p>
${testnet ? `<a href="https://portal.hedera.com/faucet?address=${encodeURIComponent(profile.agentAccount)}" target="_blank" rel="noreferrer">Open faucet with agent address ↗</a>` : ''}
</div>
${testnet ? '<p role="status" id="funding-status">After funding, check the account to continue.</p>' : ''}
<form class="retry-run" method="post" action="/runs/${run.id}/resume"><button type="submit">Check account and run agent</button></form>
<a href="https://hashscan.io/${network}/account/${recipient}" target="_blank" rel="noreferrer">View address on HashScan ↗</a>
${testnet ? '<p>If the faucet cannot verify eligibility, <a href="https://portal.hedera.com/register/" target="_blank" rel="noreferrer">create a separate testnet account on Hedera</a>, then select Edit setup and enter its public 0.0.… ID under Agent account.</p>' : ''}
<a href="/">Edit setup</a></section></main></body></html>`;
  }
  const content = pending
    ? '<p role="status">Reading the Hedera accounts and running your agent. This page updates automatically.</p>'
    : result
      ? '<h2>' + escape(result.proposal.action) + '</h2><p>' + escape(result.proposal.reason) + '</p>'
      : '<p role="alert">' + escape(run.error) + '</p>';
  return documentStart('Agent recommendation', { refresh: pending }) + `<main class="result-page">
<section aria-labelledby="run-title"><p class="notice">${run.sample ? 'Public read-only example' : 'Setup saved'} · Hedera ${escape(profile.network)}</p>
<h1 id="run-title">${pending ? 'Running your agent' : result ? 'Agent recommendation' : 'Agent run stopped'}</h1>
<div class="run-result">${content}</div>
<dl><dt>${run.sample ? 'Public example account' : 'Owner'}</dt><dd>${escape(result?.owner ?? profile.owner)}</dd>
${result ? '<dt>Owner balance</dt><dd>' + escape(formatHbar(result.ownerBalanceTinybar)) + ' ℏ</dd>' : ''}
<dt>Agent account</dt><dd>${escape(result?.agent ?? (profile.agentAccount ? profile.agentAccount + (result ? ' · awaiting activation' : '') : 'Read-only · no account needed'))}</dd>
${result?.agentBalanceTinybar != null ? '<dt>Agent balance</dt><dd>' + escape(formatHbar(result.agentBalanceTinybar)) + ' ℏ · <a href="https://hashscan.io/' + escape(profile.network) + '/account/' + escape(result.agent) + '" target="_blank" rel="noreferrer">Verify account ↗</a></dd>' : ''}</dl>
${result && !result.agent && profile.agentAccount ? '<details><summary>Optional testnet funding</summary><a href="https://portal.hedera.com/faucet?address=' + encodeURIComponent(profile.agentAccount) + '" target="_blank" rel="noreferrer">Open Hedera faucet with agent address ↗</a></details>' : ''}
${result ? '<p><a class="next-example" href="/runs/' + run.id + '/replay">Run LP decision replay →</a></p><small>Explore the March 2023 USDC depeg with simulated liquidity.</small>' : ''}
<a href="/">${run.error ? 'Review setup and retry' : 'Back to setup'}</a></section></main></body></html>`;
}

const server = createServer(async (request, response) => {
  function send(status, type, body) {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; connect-src https://testnet.mirrornode.hedera.com; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
    response.end(body);
  }
  if (request.headers.host !== host) return send(403, 'text/plain', 'Open ' + origin);
  try {
    if (request.method === 'GET' && request.url.startsWith('/runs/')) {
      if (latestRun?.result && request.url === '/runs/' + latestRun.id + '/replay') {
        return send(200, 'text/html; charset=utf-8', await replayPage(latestRun));
      }
      if (latestRun && request.url === '/runs/' + latestRun.id) {
        return send(200, 'text/html; charset=utf-8', recommendationPage(latestRun));
      }
      return send(404, 'text/html; charset=utf-8', page(await readProfile() ?? {}, 'This run is no longer available. Start a new run below.'));
    }
    if (request.method === 'GET' && ['/', '/?saved'].includes(request.url)) {
      return send(200, 'text/html; charset=utf-8', page(await readProfile() ?? {},
        request.url === '/?saved' ? 'Settings saved. You can run the agent below.' : ''));
    }
    const assets = { '/setup.css': ['setup.css', 'text/css'], '/wallet.js': ['setup-wallet.js', 'text/javascript'],
      '/funding.js': ['setup-funding.js', 'text/javascript'],
      '/ethers.js': ['../packages/decision/node_modules/ethers/dist/ethers.min.js', 'text/javascript'],
      '/brand.svg': ['../packages/dashboard/app/icon.svg', 'image/svg+xml'],
      '/hedera.svg': ['../packages/dashboard/public/logos/hedera.svg', 'image/svg+xml'],
      '/depth.webp': ['assets/liquidity-depth.webp', 'image/webp'] };
    if (request.method === 'GET' && Object.hasOwn(assets, request.url)) {
      const [file, type] = assets[request.url];
      return send(200, type, await readFile(new URL(file, import.meta.url)));
    }
    const sample = request.url === '/example';
    const resume = latestRun && request.url === '/runs/' + latestRun.id + '/resume';
    if (request.method !== 'POST' || (request.url !== '/profile' && !resume && !sample)) return send(404, 'text/plain', 'Page not found.');
    if (request.headers.origin !== origin || request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      return send(403, 'text/plain', 'Save the form from ' + origin);
    }
    if (sample) {
      if (saving || latestRun?.pending) return send(409, 'text/html; charset=utf-8', page(await readProfile() ?? {}, 'Another run is in progress. Try again when it finishes.', true));
      const run = startRecommendation({ network: 'testnet', owner: '0.0.11720073', agentAccount: '', module: example }, randomUUID(), true);
      response.writeHead(303, { Location: '/runs/' + run.id, 'Cache-Control': 'no-store' });
      return response.end();
    }
    if (resume) {
      if (saving) return send(409, 'text/plain', 'Another setup is being saved.');
      if (latestRun.needsFundingCheck) startRecommendation(latestRun.profile, latestRun.id);
      response.writeHead(303, { Location: '/runs/' + latestRun.id, 'Cache-Control': 'no-store' });
      return response.end();
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 8192) return send(413, 'text/plain', 'Form exceeds the size limit.');
      chunks.push(chunk);
    }
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const profile = Object.fromEntries(['network', 'owner', 'agentAccount', 'module'].map(key => [key, form.get(key)?.trim() ?? '']));
    if (saving || latestRun?.pending) {
      return send(409, 'text/html; charset=utf-8', page(profile, 'Another setup or agent run is in progress. Try again when it finishes.', true));
    }
    saving = true;
    try {
      await saveProfile(profile);
    } catch (error) {
      const message = error.code === 'ENOENT' ? 'The agent module file could not be found. Check the path.' : error.message;
      return send(400, 'text/html; charset=utf-8', page(profile, message, true));
    } finally {
      saving = false;
    }
    const run = startRecommendation(profile);
    response.writeHead(303, { Location: '/runs/' + run.id, 'Cache-Control': 'no-store' });
    response.end();
  } catch {
    send(500, 'text/plain', 'Could not read or save the local operator settings.');
  }
});
server.on('error', error => { console.error('Browser setup:', error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log('Open ' + origin + '/ to configure this project.'));
