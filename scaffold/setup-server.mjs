import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { example, readProfile, saveProfile } from './operator-profile.mjs';

const port = Number(process.env.MAKERMIND_SETUP_PORT || 4186);
const host = '127.0.0.1:' + port;
const origin = 'http://' + host;
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function page(profile = {}, message = '', failed = false) {
  const account = '(0\\.0\\.[1-9][0-9]{0,18}|0x[0-9a-fA-F]{40})';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Operator setup · MakerMind</title><link rel="stylesheet" href="/setup.css"><script src="/wallet.js" defer></script></head>
<body><header>MakerMind <span>Scaffold HBAR</span></header>
<main><h1>Set up your agent</h1><p>Choose the Hedera accounts your agent will read. Only public addresses are needed.</p>
<form method="post" action="/profile">
<label for="network">Network</label><select id="network" name="network"><option value="testnet">Hedera testnet</option><option value="mainnet" ${profile.network === 'mainnet' ? 'selected' : ''}>Hedera mainnet</option></select>
<label for="owner">Owner wallet</label><div class="wallet"><input id="owner" name="owner" required pattern="${account}" value="${escape(profile.owner)}" placeholder="0.0.1234 or 0x…" spellcheck="false"><button type="button" id="connect">Use browser wallet</button></div>
<small id="wallet-status" role="status"></small>
<label for="agent">Agent account</label><input id="agent" name="agentAccount" required pattern="${account}" value="${escape(profile.agentAccount)}" placeholder="Public Hedera account ID or EVM address" spellcheck="false">
<label for="module">Agent module</label><input id="module" name="module" required value="${escape(profile.module ?? example)}" spellcheck="false"><small>Path to a JavaScript file on this computer that exports <code>propose(context)</code>.</small>
<button type="submit">Save operator setup</button>
${message ? '<p role="' + (failed ? 'alert' : 'status') + '">' + escape(message) + '</p>' : ''}
</form></main></body></html>`;
}

const server = createServer(async (request, response) => {
  function send(status, type, body) {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
    response.end(body);
  }
  if (request.headers.host !== host) return send(403, 'text/plain', 'Open ' + origin);
  try {
    if (request.method === 'GET' && ['/', '/?saved'].includes(request.url)) {
      return send(200, 'text/html; charset=utf-8', page(await readProfile() ?? {},
        request.url === '/?saved' ? 'Settings saved. Run npm run agent:run in the generated project.' : ''));
    }
    const assets = { '/setup.css': ['setup.css', 'text/css'], '/wallet.js': ['setup-wallet.js', 'text/javascript'] };
    if (request.method === 'GET' && Object.hasOwn(assets, request.url)) {
      const [file, type] = assets[request.url];
      return send(200, type, await readFile(new URL(file, import.meta.url)));
    }
    if (request.method !== 'POST' || request.url !== '/profile') return send(404, 'text/plain', 'Page not found.');
    if (request.headers.origin !== origin || request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
      return send(403, 'text/plain', 'Save the form from ' + origin);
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
    try {
      await saveProfile(profile);
    } catch (error) {
      const message = error.code === 'ENOENT' ? 'The agent module file could not be found. Check the path.' : error.message;
      return send(400, 'text/html; charset=utf-8', page(profile, message, true));
    }
    response.writeHead(303, { Location: '/?saved', 'Cache-Control': 'no-store' });
    response.end();
  } catch {
    send(500, 'text/plain', 'Could not read or save the local operator settings.');
  }
});
server.on('error', error => { console.error('Browser setup:', error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log('Open ' + origin + '/ to configure this project.'));
