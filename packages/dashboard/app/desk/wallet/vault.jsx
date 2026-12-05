'use client';

import { useEffect, useMemo, useState } from 'react';
import { AbiCoder, BrowserProvider, Contract, ZeroAddress, formatEther, keccak256 } from 'ethers';
import { MINT_TERMS } from '../../../../decision/range-receipt.mjs';
import { connectBrowserWallet } from '../../../lib/wallet';
import { executor, holdings, prepareOwnerAction, readRecord, reviewTransaction, sendReviewed, settlePending, testnet, vaultAbi } from '../../../lib/judge-wallet';

const actionGroups = [
  { title: 'Fund and set up vault', actions: [
    ['fundFees', 'Deposit 1 HBAR for vault fees'], ['associate', 'Associate pool assets'],
    ['approve0', 'Approve 5 mmrUSDC'], ['approve1', 'Approve 5 mmrUSD'], ['approveMint', 'Approve one LP mint'],
  ] },
  { title: 'Executor permissions', actions: [
    ['delegate', 'Authorize restricted executor'], ['heartbeat', 'Arm 10-minute heartbeat'], ['revoke', 'Revoke executor'],
  ] },
  { title: 'Withdraw assets', actions: [
    ['withdrawInventory', 'Withdraw available tokens'], ['withdrawHbar', 'Withdraw vault HBAR'],
  ] },
];
export default function JudgeVault({ id, wallet, record, reload }) {
  const provider = useMemo(testnet, []);
  const [account, setAccount] = useState(null);
  const [vault, setVault] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(null);
  const [serial, setSerial] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [executorHash, setExecutorHash] = useState('');
  useEffect(() => {
    let active = true;
    async function read() {
      const personal = await holdings(provider, wallet.address);
      if (active) setAccount(personal);
      if (record.vault) {
        const contract = new Contract(record.vault, vaultAbi, provider);
        const [owner, delegate, withdrawOnly, balances] = await Promise.all([
          contract.owner(), contract.executor(), contract.withdrawOnly(), holdings(provider, record.vault)]);
        if (owner !== wallet.address) throw new Error('The vault owner does not match the unlocked wallet.');
        if (active) setVault({ delegate, withdrawOnly, balances });
      }
    }
    read().catch(() => { if (active) setError('Could not read verified wallet or vault balances. Refresh to retry.'); });
    return () => { active = false; };
  }, [wallet.address, record.vault, provider, refresh]);

  async function perform(action) {
    setBusy(true); setError('');
    try { await action(); }
    catch (error) { setError(error.shortMessage || error.message); }
    finally { reload(); setBusy(false); }
  }
  function preview(kind, label) {
    return perform(async () => {
      const action = await prepareOwnerAction(kind, wallet, provider, readRecord(id), serial);
      setReview({ kind, label, approval: action.approval, tx: await reviewTransaction(wallet, provider, action.tx) });
    });
  }
  function reconcile() { return perform(async () => { await settlePending(id, provider); setRefresh(n => n + 1); }); }
  useEffect(() => {
    if (!record.pending) return;
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        const next = await settlePending(id, provider);
        if (!stopped && !next.pending) { reload(); setRefresh(n => n + 1); }
      } catch { /* Manual receipt check remains available. */ }
    }, 4500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [id, provider, record.pending, reload]);
  function confirm() {
    return perform(async () => {
      await sendReviewed(id, wallet, provider, review.tx, { kind: review.kind, approval: review.approval });
      setReview(null);
      await settlePending(id, provider);
      setRefresh(n => n + 1);
    });
  }
  function submitAsExecutor() {
    return perform(async () => {
      const connected = await connectBrowserWallet();
      if (connected.address.toLowerCase() !== executor) throw new Error('Select the authorized restricted executor in your external wallet.');
      const browser = new BrowserProvider(connected.provider);
      const signer = await browser.getSigner();
      const contract = new Contract(record.vault, vaultAbi, signer);
      const { nonce, terms } = record.approval;
      const digest = keccak256(AbiCoder.defaultAbiCoder().encode(['uint256', 'address', 'uint256', MINT_TERMS], [296, record.vault, nonce, terms]));
      if (await contract.owner() !== wallet.address || (await contract.executor()).toLowerCase() !== executor ||
          await contract.approvedMint() !== digest || await contract.withdrawOnly()) throw new Error('The mint approval is inactive.');
      const quote = await fetch('/api/judge/mint?vault=' + record.vault).then(r => r.json());
      if (!quote.feeWei || BigInt(quote.feeWei) > BigInt(terms[6])) throw new Error('The current fee exceeds the approval or the quote expired.');
      const receipt = await contract.executeMint(nonce, terms, { value: quote.feeWei });
      setExecutorHash(receipt.hash);
    });
  }
  const locked = busy || !!review || !!record.pending;
  const balances = amounts => amounts ? amounts.map((amount, i) => amount + ' ' + ['HBAR', 'mmrUSDC', 'mmrUSD'][i]).join(' · ') : 'Reading Hedera testnet…';
  return <section className="demo-live"><h2>Your Hedera testnet funds</h2>
    <a className="demo-address" href={'https://hashscan.io/testnet/account/' + wallet.address}>{wallet.address}</a>
    <p>{balances(account)}</p>
    <button className="demo-secondary" disabled={busy} onClick={() => { setError(''); setRefresh(n => n + 1); }}>Refresh balances</button>
    <h3>Your LP vault</h3>
    {record.vault ? <>
      <a className="demo-address" href={'https://hashscan.io/testnet/contract/' + record.vault}>{record.vault}</a>
      <p>{balances(vault?.balances)}</p>
      {vault && <p>Executor {vault.delegate === ZeroAddress ? 'unassigned' : vault.delegate} · {vault.withdrawOnly ? 'Withdraw-only' : 'Heartbeat active'}</p>}
      {actionGroups.map(({ title, actions }) => <details className="owner-details" key={title}>
        <summary>{title}</summary>
        <div className="demo-links">{actions.map(([kind, label]) => <button type="button" className="demo-secondary" disabled={locked} key={kind} onClick={() => preview(kind, label)}>{label}</button>)}</div>
        {title === 'Withdraw assets' && <div className="demo-form">
          <input aria-label="Position NFT serial" placeholder="Position NFT serial" value={serial} onChange={e => setSerial(e.target.value)} />
          <button disabled={locked || !serial} onClick={() => preview('withdrawPosition', 'Withdraw position #' + serial)}>Withdraw LP NFT</button>
        </div>}
      </details>)}
      {record.approval && <button className="demo-secondary" disabled={locked} onClick={submitAsExecutor}>Submit approved mint with executor wallet</button>}
      {executorHash && <p><a href={'https://hashscan.io/testnet/transaction/' + executorHash}>Executor submission receipt</a></p>}
    </> : <><p>Create a personal vault to set token allowances, approve a mint, revoke delegation, or withdraw your assets.</p>
      <button disabled={locked} onClick={() => preview('deploy', 'Create my LP vault')}>Create my LP vault</button></>}
    {review && <div className="demo-result"><h3>{review.label}</h3>
      <p className="demo-address">From {wallet.address} · {review.tx.to ? 'To ' + review.tx.to : 'New MandateVault contract'}</p>
      {review.approval && <p>Up to 5 of each mock token · ticks {review.approval.terms[0]} to {review.approval.terms[1]} · expires {new Date(Number(review.approval.terms[7]) * 1000).toLocaleTimeString()}</p>}
      <p>Transfer {formatEther(review.tx.value ?? 0n)} HBAR · maximum network fee {formatEther(review.tx.gasLimit * review.tx.maxFeePerGas)} HBAR</p>
      <button disabled={busy} onClick={confirm}>Sign with my funding wallet</button>{' '}
      <button disabled={busy} className="demo-secondary" onClick={() => setReview(null)}>Cancel</button></div>}
    {record.pending && <p><a href={'https://hashscan.io/testnet/transaction/' + record.pending.hash}>Pending owner transaction</a>{' '}
      <button disabled={busy} onClick={reconcile}>Check receipt</button></p>}
    {record.lastTx && <p><a href={'https://hashscan.io/testnet/transaction/' + record.lastTx.hash}>{record.lastTx.success ? 'Confirmed' : 'Failed'} owner transaction</a></p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
