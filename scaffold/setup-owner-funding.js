// HBAR amounts in Ethereum JSON-RPC use 18 decimals. Hedera transfers have eight.
import { formatEther, parseEther, toQuantity } from '/ethers.js';

const $ = id => document.getElementById(id);
const chainId = '0x127';
const storageKey = 'makermind.mainnet.owner-funding.v1';
const hashPattern = /^0x[0-9a-f]{64}$/i;
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const saved = () => JSON.parse(localStorage.getItem(storageKey));
const status = message => { $('fund-status').textContent = message; };
let preview;

function target(id) {
  const value = $(id).value.trim();
  if (!/^\d{1,9}(\.\d{1,8})?$/.test(value)) throw new Error('Enter a nonnegative HBAR target with up to eight decimals.');
  return parseEther(value);
}

function rpc(method, params = []) {
  if (!window.ethereum?.request) throw new Error('Open setup with an EVM wallet connected to your Hedera owner.');
  return window.ethereum.request({ method, params });
}

async function readFunding(path, fields) {
  const response = await fetch(path + '?' + new URLSearchParams(fields), { cache: 'no-store' });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not verify the funding recipients.');
  return result;
}

async function wallet(owner, connect) {
  if (await rpc('eth_chainId') !== chainId) {
    if (!connect) throw new Error('Select Hedera mainnet in your wallet.');
    await rpc('wallet_switchEthereumChain', [{ chainId }]);
    if (await rpc('eth_chainId') !== chainId) throw new Error('Select Hedera mainnet in your wallet.');
  }
  const [account] = await rpc(connect ? 'eth_requestAccounts' : 'eth_accounts');
  if (!same(account, owner)) throw new Error('Select the saved Hedera owner account in your wallet.');
}

async function plan() {
  const agentTarget = target('agent-target');
  const vaultTarget = target('vault-target');
  const vault = $('fund-vault').value.trim();
  if (vaultTarget && !vault) throw new Error('Enter the deployed vault address for its top-up.');
  if (!agentTarget && !vaultTarget) throw new Error('Enter a target for the agent or vault.');
  const ids = await readFunding('/funding-recipients', { vault });
  const steps = [];
  const lines = ['Owner balance · ' + formatEther(ids.balances.owner) + ' HBAR'];
  for (const [role, desired] of [['agent', agentTarget], ['vault', vaultTarget]]) {
    if (!desired) continue;
    const to = ids[role];
    const balance = BigInt(ids.balances[role]);
    const shortfall = desired > balance ? desired - balance : 0n;
    lines.push(role + ' · ' + to + '\nCurrent ' + formatEther(balance) + ' HBAR · target ' + formatEther(desired) +
      ' HBAR · transfer ' + formatEther(shortfall) + ' HBAR');
    if (shortfall) steps.push({ role, to, value: toQuantity(shortfall), target: toQuantity(desired) });
  }
  $('fund-preview').textContent = lines.join('\n\n');
  preview = { owner: ids.owner, vault, steps };
  status(steps.length ? 'Review the recipients and amounts. Your wallet will show network fees for each signature.' : 'Both requested targets are already funded.');
}

async function reconcile(pending, poll = false) {
  const hash = pending.hash || $('fund-hash').value.trim();
  if (!hashPattern.test(hash || '')) throw new Error('Check your wallet activity and enter the hash of the requested transfer.');
  let proof = await readFunding('/funding-receipt', { hash });
  for (let attempt = 0; poll && !proof.receipt && attempt < 7; attempt++) {
    await new Promise(resolve => setTimeout(resolve, Math.min(1500 * (attempt + 1), 6000)));
    proof = await readFunding('/funding-receipt', { hash });
  }
  const { receipt, tx, block } = proof;
  if (!receipt) throw new Error('Awaiting the receipt. Check again before requesting another transfer.');
  if (!tx || !block || !same(block.hash, receipt.blockHash) || !same(receipt.transactionHash, hash) ||
      !same(tx.hash, hash) || !same(tx.blockHash, receipt.blockHash) || BigInt(receipt.blockNumber) <= BigInt(pending.head) ||
      !same(tx.from, pending.owner) || !same(tx.to, pending.to) || BigInt(tx.value) !== BigInt(pending.value) ||
      (pending.nonce != null && (tx.nonce == null || BigInt(tx.nonce) !== BigInt(pending.nonce))) ||
      tx.input !== '0x' || !['0x0', '0x1'].includes(receipt.status)) {
    throw new Error('Receipt does not match the requested owner transfer.');
  }
  localStorage.removeItem(storageKey);
  if (receipt.status === '0x0') throw new Error('The transfer reverted. Preview current balances before trying again.');
  return hash;
}

async function checkTransfer(step, vault, original) {
  const fields = { vault, role: step.role, value: step.value, target: step.target };
  if (original) fields.originalHead = original.head;
  const ids = await readFunding('/funding-recipients', fields);
  if (original && (!same(ids.owner, original.owner) || !same(ids[step.role], original.to) ||
      ids.nonce == null || (original.nonce != null && BigInt(ids.nonce) !== BigInt(original.nonce))))
    throw new Error('The original wallet, balance or nonce changed. Check wallet activity before retrying.');
  return ids;
}

async function reviewRetry(pending) {
  const vault = pending.role === 'vault' ? pending.to : '';
  const ids = await checkTransfer(pending, vault, pending);
  $('fund-preview').textContent = 'Hedera mainnet · owner ' + ids.owner + '\n' +
    pending.role + ' · ' + pending.to + '\nTransfer ' + formatEther(pending.value) +
    ' HBAR · estimated network fee ' + formatEther(BigInt(ids.price) * BigInt(ids.gas)) + ' HBAR';
  preview = { owner: ids.owner, vault, steps: [pending], retry: { ...pending, nonce: ids.nonce } };
  status('Owner nonce checked. Review the same transfer in your wallet to proceed.');
}

async function authorize() {
  const reviewed = preview;
  preview = null;
  await wallet(reviewed.owner, true);
  for (const step of reviewed.steps) {
    const ids = await checkTransfer(step, reviewed.vault, reviewed.retry);
    if (!same(ids.owner, reviewed.owner) || !same(ids[step.role], step.to)) throw new Error('Wallet setup changed. Preview again.');
    const balance = BigInt(ids.balances[step.role]);
    if (balance >= BigInt(step.target)) continue;
    if (BigInt(step.target) - balance !== BigInt(step.value)) throw new Error('The balance changed. Preview the new amount.');
    const tx = { chainId, from: ids.owner, to: step.to, value: step.value, gas: ids.gas, gasPrice: ids.price, nonce: ids.nonce, type: '0x0' };
    if (BigInt(ids.balances.owner) < BigInt(step.value) + BigInt(ids.gas) * BigInt(ids.price))
      throw new Error('Owner balance is below the transfer plus the estimated fee.');
    await wallet(ids.owner, false);
    const pending = { ...step, owner: ids.owner, head: reviewed.retry?.head ?? ids.head, nonce: ids.nonce };
    localStorage.setItem(storageKey, JSON.stringify(pending));
    status('Review the ' + step.role + ' transfer in your owner wallet.');
    try {
      pending.hash = await rpc('eth_sendTransaction', [tx]);
    } catch (error) {
      if (error.code === 4001 && !reviewed.retry) localStorage.removeItem(storageKey);
      if (/eth_gasPrice/i.test(error.message) && /rate.?limit/i.test(error.message))
        throw new Error('The wallet could not fetch its gas price. Check wallet activity. If you did not sign or queue the transfer, choose Review retry.');
      throw error;
    }
    localStorage.setItem(storageKey, JSON.stringify(pending));
    status('Submitted ' + pending.hash + '. Waiting for confirmation…');
    const hash = await reconcile(pending, true);
    $('fund-preview').textContent += '\nConfirmed ' + step.role + ' · ' + hash;
  }
  status('Funding complete. Continue to agents.');
}

function render() {
  const pending = saved();
  $('fund-authorize').hidden = !preview?.steps.length || Boolean(pending && !preview.retry);
  $('fund-retry').hidden = !pending || Boolean(pending.hash) || Boolean(preview?.retry);
  $('fund-check').hidden = !pending;
  $('recover-label').hidden = !pending || Boolean(pending.hash);
}

async function run(action) {
  try {
    await navigator.locks.request(storageKey, { ifAvailable: true }, async lock => {
      if (!lock) throw new Error('A funding request is already open in another tab.');
      const pending = saved();
      if (action === 'check' && pending) {
        status('Confirmed ' + await reconcile(pending) + '. Preview balances to continue.');
      } else if (action === 'retry' && pending && !pending.hash) {
        preview = null;
        await reviewRetry(pending);
      } else if (action === 'send' && pending && !pending.hash && preview?.retry &&
          same(preview.retry.owner, pending.owner) && same(preview.retry.to, pending.to) &&
          preview.retry.value === pending.value && preview.retry.head === pending.head) {
        await authorize();
      } else if (pending) {
        throw new Error('Reconcile the previous transfer first.');
      } else if (action === 'preview') {
        status('Reading Hedera mainnet balances…');
        $('fund-preview').textContent = '';
        preview = null;
        await plan();
      } else if (action === 'send' && preview) {
        await authorize();
      }
    });
  } catch (error) { status(error.message); }
  finally { render(); }
}

$('targets').onsubmit = event => { event.preventDefault(); run('preview'); };
$('targets').oninput = () => { preview = null; $('fund-preview').textContent = ''; render(); };
$('fund-authorize').onclick = () => run('send');
$('fund-retry').onclick = () => run('retry');
$('fund-check').onclick = () => run('check');
if (saved()) status('Previous owner transfer awaiting reconciliation. ' + (saved().hash || 'Check wallet activity for its hash.'));
render();
