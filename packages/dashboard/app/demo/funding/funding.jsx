'use client';

import { formatEther } from 'ethers';
import { useCallback, useEffect, useState } from 'react';
import { Logo, PoweredByHedera, fonts } from '../../brand';
import { confirmReceipt, connectBrowserWallet } from '../../../lib/wallet';

const savedPending = 'makermind.hedera.demo-funding-pending';
const validHash = /^0x[0-9a-f]{64}$/i;
const receiptUrl = (hash) => `https://hashscan.io/testnet/transaction/${hash}`;
const signerFor = (funding) => funding?.status === 'owner-approved' ? funding.executorAddress : funding?.owner;

export default function Funding() {
  const [funding, setFunding] = useState(null);
  const [wallet, setWallet] = useState(null);
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/desk/demo/funding', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Funding status is unavailable.');
      setFunding(data);
      setError('');
      return data;
    } catch (reason) { setError(reason.message); return null; }
  }, []);

  useEffect(() => {
    try {
      const previous = JSON.parse(localStorage.getItem(savedPending) ?? 'null');
      if (previous && validHash.test(previous.hash)) setPending(previous);
    } catch { /* Chain state is still available in private mode. */ }
    refresh();
  }, [refresh]);

  async function inspectReceipt(transaction) {
    const receipt = await confirmReceipt(transaction.hash);
    if (receipt.status === 'pending') return;
    if (receipt.status === 'failed') setError('The transaction failed. Review the receipt before trying again.');
    try {
      localStorage.removeItem(savedPending);
    } catch { /* Keep the receipt visible in this tab. */ }
    setPending(null);
    if (receipt.status === 'success') await refresh();
  }

  async function connect() {
    setBusy(true);
    setError('');
    try {
      const connected = await connectBrowserWallet();
      if (connected.address.toLowerCase() !== signerFor(funding)) {
        throw new Error(funding.status === 'owner-approved' ? 'Choose the restricted executor wallet shown on this page.' : 'Choose the LP owner account shown on this page.');
      }
      setWallet(connected);
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  }

  async function sign() {
    setBusy(true);
    setError('');
    try {
      const current = await refresh();
      if (!current?.action || current.action.to !== funding.action.to || current.action.data !== funding.action.data
        || current.action.gas !== funding.action.gas || current.action.value !== funding.action.value
        || signerFor(current) !== signerFor(funding)) {
        throw new Error('Funding state changed. Review the refreshed action.');
      }
      const { provider, address } = wallet;
      const [chain, [signer], balance, gasPrice] = await Promise.all([
        provider.request({ method: 'eth_chainId' }), provider.request({ method: 'eth_accounts' }),
        provider.request({ method: 'eth_getBalance', params: [address, 'latest'] }),
        provider.request({ method: 'eth_gasPrice' }),
      ]);
      if (BigInt(chain) !== 296n || signer?.toLowerCase() !== signerFor(current) || address.toLowerCase() !== signerFor(current)) {
        throw new Error('Select the indicated signer on Hedera testnet before continuing.');
      }
      const { to, data, gas, value = '0x0' } = current.action;
      if (BigInt(gasPrice) <= 0n) throw new Error('Hedera did not return a usable gas price. Try again.');
      const required = BigInt(gasPrice) * BigInt(gas) + BigInt(value);
      if (BigInt(balance) < required) {
        throw new Error(`The signing wallet has ${formatEther(balance)} HBAR. This action requires up to ${formatEther(required)} HBAR at the current gas price.`);
      }
      const hash = await provider.request({ method: 'eth_sendTransaction', params: [{
        from: address, to, data, gas, value, maxFeePerGas: gasPrice, maxPriorityFeePerGas: '0x0',
      }] });
      if (!validHash.test(hash)) throw new Error('The wallet did not return a transaction hash.');
      const transaction = { hash };
      setPending(transaction);
      try { localStorage.setItem(savedPending, JSON.stringify(transaction)); } catch { /* Keep it in this tab. */ }
      await inspectReceipt(transaction);
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  }

  const approvalHash = funding?.approval?.hash;
  const executorCommand = validHash.test(approvalHash ?? '')
    ? `(read -rs 'MAKERMIND_EXECUTOR_KEY?Restricted Hedera executor key: ' && echo && export MAKERMIND_EXECUTOR_KEY && node packages/decision/submit-demo-mint.mjs ${approvalHash})`
    : '';
  const signerConnected = wallet?.address.toLowerCase() === signerFor(funding);
  return <main className={`onboard demo-page ${fonts}`}>
    <header><Logo size={22} /><PoweredByHedera /></header>
    <div className="demo-frame">
      <nav className="demo-links" aria-label="Demo navigation"><a href="/demo">Testnet walkthrough</a><a href="/desk?source=verified&view=funded">Funded positions</a></nav>
      <section className="demo-intro">
        <span className="demo-label">Owner controls · Hedera testnet</span>
        <h1>Fund the demo vault</h1>
        <p>Prepare up to 5 mmrUSDC and 5 mmrUSD for one SaucerSwap V2 position. The owner approves the exact mint, and the restricted executor submits it.</p>
      </section>
      {funding && <section className="demo-live" aria-label="Funding status">
        <p>Vault <strong>{funding.vault}</strong> · Executor <strong>{funding.executor}</strong></p>
        <p>LP owner <strong className="demo-address">{funding.owner}</strong></p>
        {funding.status === 'ready' && !pending && <>
          <h2>{funding.action.label}</h2>
          <p>{funding.action.detail}</p>
          <button type="button" disabled={busy} onClick={signerConnected ? sign : connect}>{signerConnected ? 'Review in MetaMask' : 'Connect LP owner'}</button>
        </>}
        {pending && <p role="status"><a href={receiptUrl(pending.hash)}>Funding transaction ↗</a>{' '}
          <button type="button" disabled={busy} onClick={async () => { setBusy(true); try { await inspectReceipt(pending); } finally { setBusy(false); } }}>Check receipt</button></p>}
        {funding.status === 'needs-tokens' && <p>Owner balances are {funding.balances[0]} mmrUSDC and {funding.balances[1]} mmrUSD.</p>}
        {funding.status === 'approval-indexing' && <p role="status">The vault recorded the approval. Waiting for Hedera Mirror Node to index its receipt.</p>}
        {funding.status === 'owner-approved' && !pending && <div className="demo-result">
          <h2>Owner approved the mint</h2>
          <p><a href={receiptUrl(approvalHash)}>Verified owner approval ↗</a> · Expires {new Date(funding.approval.expiresAt).toLocaleTimeString()}</p>
          <p>Restricted executor <strong className="demo-address">{funding.executorAddress}</strong></p>
          <p>{funding.action.detail}</p>
          <button type="button" disabled={busy} onClick={signerConnected ? sign : connect}>
            {signerConnected ? 'Review approved mint in MetaMask' : 'Connect restricted executor'}
          </button>
          {executorCommand && <details><summary>Run locally with the restricted executor</summary>
            <pre className="demo-command"><code>{executorCommand}</code></pre>
          </details>}
        </div>}
        {funding.status === 'indexing' && <p role="status">Waiting for Mirror Node to confirm custody. Refresh before starting another mint.</p>}
        {funding.status === 'funded' && <p>Position #{funding.funded.serial} holds liquidity. <a href="/desk?source=verified&view=funded">View funded position</a>
          {funding.funded.transaction && <> · <a href={receiptUrl(funding.funded.transaction)}>Mint receipt ↗</a></>}</p>}
        {!pending && <p><button className="demo-secondary" type="button" disabled={busy} onClick={refresh}>Refresh funding status</button></p>}
      </section>}
      {!funding && !error && <p role="status">Checking the owner, executor, and pool…</p>}
      {error && <div className="demo-live" role="alert"><p>{error}</p><button type="button" onClick={refresh}>Check again</button></div>}
    </div>
  </main>;
}
