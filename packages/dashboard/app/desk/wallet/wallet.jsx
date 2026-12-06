'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Logo, PoweredByHedera, fonts } from '../../brand';
import { savedWalletId, savedWallets, readRecord, saveRecord, unlockAccount, testnet, reviewTransaction, sendReviewed, settlePending } from '../../../lib/judge-wallet';
import { judgeClaimMessage, starter } from '../../../../decision/starter-grant.mjs';
import { OwnerControls, OwnerLink } from '../owner-controls';
import JudgeCases from './cases';
import JudgeVault from './vault';

export default function JudgeWallet({ createNew }) {
  const [accounts, setAccounts] = useState([]);
  const [id, setId] = useState('');
  const [file, setFile] = useState(null);
  const [password, setPassword] = useState('');
  const [wallet, setWallet] = useState(null);
  const [record, setRecord] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [section, setSection] = useState('vault');
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try {
      const stored = createNew ? null : savedWalletId();
      setId(stored || crypto.randomUUID());
      setRecord(stored ? readRecord(stored) : null);
      setAccounts(savedWallets());
      setReady(true);
    } catch { setError('Allow local browser storage to create and reopen your encrypted wallet.'); }
  }, [createNew]);
  const reload = useCallback(() => setRecord(readRecord(id)), [id]);
  const redeem = useCallback(async (owner) => {
    const signature = await owner.signMessage(judgeClaimMessage(owner.address));
    const response = await fetch('/api/judge/wallet', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: owner.address, signature }) });
    const grant = await response.json();
    if (!response.ok) throw new Error(grant.error);
    if (grant.address !== owner.address) throw new Error('Funding response did not match your wallet.');
    await navigator.locks.request('makermind.judge.v1.' + id, () => {
      saveRecord(id, { ...readRecord(id), grant });
    });
    reload();
  }, [id, reload]);
  async function open(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      if (!window.isSecureContext || !navigator.locks) throw new Error('Open this desk using HTTPS or localhost.');
      const owner = await unlockAccount(id, password, file);
      localStorage.setItem('makermind.judge.last', id);
      setAccounts(savedWallets());
      if (createNew) window.history.replaceState(window.history.state, '', '/desk/wallet');
      setSection(readRecord(id).vault ? 'cases' : 'vault');
      setWallet(owner); setPassword(''); reload();
      if (readRecord(id).grant?.status !== 'funded') await redeem(owner);
    } catch (e) { setError(e.code === 'INVALID_ARGUMENT' ? 'Could not unlock the wallet. Check your password.' : e.message); }
    finally { setBusy(false); }
  }
  async function check() {
    setBusy(true); setError('');
    try { await redeem(wallet); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  useEffect(() => {
    if (!wallet || busy || record?.grant?.status !== 'pending') return;
    const timer = setTimeout(() => { redeem(wallet).catch(e => setError(e.message)); }, 4500);
    return () => clearTimeout(timer);
  }, [wallet, busy, record, redeem]);
  function backup() {
    const data = { ...JSON.parse(record.keystore), judge: { deploymentHash: record.deploymentHash } };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = wallet.address + '.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const funded = record?.grant?.status === 'funded';
  const hasDesk = wallet && funded;
  const personalWallet = useMemo(() => wallet && record?.vault ? {
    kind: 'personal', address: wallet.address, vaultAddress: record.vault,
    signMessage: message => wallet.signMessage(message),
    async submit(transaction, action) {
      const provider = testnet();
      try {
        const review = await reviewTransaction(wallet, provider, transaction);
        const pending = await sendReviewed(id, wallet, provider, review, { kind: action.type });
        if (action.type === 'approveReduction') localStorage.setItem('makermind.decision-approval:' + action.decisionId, pending.hash);
        // Keep the reserved hash available for receipt reconciliation even when the relay is slow.
        await settlePending(id, provider).catch(() => {});
        return pending.hash;
      } finally { reload(); provider.destroy(); }
    },
  } : null, [id, wallet, record?.vault, reload]);
  return <main className={`onboard demo-page ${fonts}`}><header><Logo size={22} /><PoweredByHedera /></header>
    <div className="demo-frame"><section className="demo-intro"><a href="/onboard">Choose a wallet</a>
      <span className="demo-label">Hedera testnet</span><h1>{hasDesk ? 'Your desk' : record ? 'Open your wallet' : 'Create a new wallet'}</h1>
      {!hasDesk && <p>Each new wallet receives {starter.hbar} test HBAR and {starter.tokens} each of mmrUSDC and mmrUSD for your LP vault.</p>}</section>
      {hasDesk && <>
        <nav className="wallet-sections" aria-label="Personal desk">
          <button type="button" aria-pressed={section === 'vault'} onClick={() => setSection('vault')}>Manage vault</button>
          <button type="button" aria-pressed={section === 'cases'} onClick={() => setSection('cases')}>Cases and agents</button>
          {personalWallet && <OwnerLink vault={record.vault}>Decisions</OwnerLink>}
        </nav>
        {personalWallet && <OwnerControls personalWallet={personalWallet} vaultAddress={record.vault} />}
        <div hidden={section !== 'vault'}><JudgeVault id={id} wallet={wallet} record={record} reload={reload} /></div>
        {section === 'cases' && <JudgeCases address={wallet.address} />}
      </>}
      <section className="demo-live"><h2>Funding wallet</h2>
        {!wallet ? <form onSubmit={open}>
          {record && accounts.length > 1 && <label>Saved wallet<select className="judge-field" value={id} onChange={e => {
            const selected = e.target.value;
            setId(selected); setRecord(readRecord(selected)); setPassword(''); setError('');
          }} disabled={busy}>{accounts.map(account => <option key={account.id} value={account.id}>{account.address}</option>)}</select></label>}
          <label>{record ? 'Wallet password' : 'Choose a wallet password'}<input className="judge-field" type="password"
            autoComplete={record ? 'current-password' : 'new-password'} minLength={record ? 1 : 10} value={password} onChange={e => setPassword(e.target.value)} disabled={!ready || busy} required /></label>
          <p>{record ? 'Unlock the owner wallet saved in this browser.' : 'Use at least 10 characters. Your password encrypts the signing key on this device.'}</p>
          {!record && <details><summary>Restore an encrypted wallet backup</summary><input aria-label="Encrypted wallet backup" type="file" accept=".json,application/json" onChange={e => setFile(e.target.files[0])} /></details>}
          <button disabled={busy || !ready}>{busy ? 'Opening wallet…' : record ? 'Unlock my wallet' : file ? 'Restore my wallet' : 'Create and fund my testnet wallet'}</button>
        </form> : <>
          <p className="demo-address">{wallet.address}</p>
          <p role="status">{funded ? 'Starter funding confirmed.' : record?.grant?.status === 'failed' ? 'The transfer failed on Hedera: ' + record.grant.reason :
            record?.grant?.status === 'unconfirmed' ? 'The transfer window has expired. Check the receipt with the organizer before retrying.' :
            busy || record?.grant?.status === 'pending' ? 'Waiting for the starter transfer to confirm…' : 'Wallet created. Starter funding is awaiting confirmation.'}</p>
          {record?.grant && <p><a href={record.grant.receipt}>Starter transfer on HashScan</a></p>}
          <div className="demo-links">{!funded && <button disabled={busy} onClick={check}>Check starter funding</button>}
            <button className="demo-secondary" onClick={backup}>Download encrypted wallet</button>
            <button className="demo-secondary" disabled={busy} onClick={() => { setWallet(null); setError(''); }}>Lock wallet</button></div>
        </>}
        {error && <p role="alert">{error}</p>}
      </section>
    </div></main>;
}
