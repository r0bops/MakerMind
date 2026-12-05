'use client';

import { useCallback, useEffect, useState } from 'react';
import { Logo, PoweredByHedera, fonts } from '../../brand';
import { digestInvite, readRecord, saveRecord, unlockAccount } from '../../../lib/judge-wallet';
import { judgeClaimMessage, starter } from '../../../../decision/judge-invite.mjs';
import JudgeCases from './cases';
import JudgeVault from './vault';

const lastInvite = 'makermind.judge.last';
const validCode = value => /^[\da-f]{64}$/.test(value);
export default function JudgeWallet({ createNew }) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const change = () => setRevision(n => n + 1);
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  return <Workspace key={revision} createNew={createNew} />;
}

function Workspace({ createNew }) {
  const [invite, setInvite] = useState('');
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
      const code = new URLSearchParams(location.hash.slice(1)).get('invite') ?? '';
      const stored = code ? digestInvite(code) : createNew ? null : localStorage.getItem(lastInvite);
      setInvite(code); setId(stored || '');
      if (stored) setRecord(readRecord(stored));
      setReady(true);
    } catch { setError('Allow local browser storage to create and reopen your encrypted wallet.'); }
  }, [createNew]);
  const reload = useCallback(() => setRecord(readRecord(id)), [id]);
  function changeInvite(code) {
    code = code.trim(); setInvite(code); setWallet(null); setError('');
    const digest = validCode(code) ? digestInvite(code) : '';
    setId(digest); setRecord(digest ? readRecord(digest) : null);
  }
  const redeem = useCallback(async (owner) => {
    if (!validCode(invite) || digestInvite(invite) !== id) throw new Error('Reopen your original invitation to check funding.');
    const signature = await owner.signMessage(judgeClaimMessage(id, owner.address));
    const response = await fetch('/api/judge/wallet', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invite, address: owner.address, signature }) });
    const grant = await response.json();
    if (!response.ok) throw new Error(grant.error);
    if (grant.address !== owner.address) throw new Error('Funding response did not match your wallet.');
    await navigator.locks.request('makermind.judge.v1.' + id, () => {
      saveRecord(id, { ...readRecord(id), grant });
    });
    reload();
  }, [invite, id, reload]);
  async function open(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      if (!window.isSecureContext || !navigator.locks) throw new Error('Open this invitation in a browser using HTTPS or localhost.');
      if (!id || (!record && !validCode(invite))) throw new Error('Enter the invitation code provided by the organizer.');
      const owner = await unlockAccount(id, password, file);
      localStorage.setItem(lastInvite, id);
      if (createNew) window.history.replaceState(window.history.state, '', '/desk/wallet' + location.hash);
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
    if (!wallet || busy || record?.grant?.status !== 'pending' || !validCode(invite)) return;
    const timer = setTimeout(() => { redeem(wallet).catch(e => setError(e.message)); }, 4500);
    return () => clearTimeout(timer);
  }, [wallet, busy, record, invite, redeem]);
  function backup() {
    const data = { ...JSON.parse(record.keystore), judge: { invite: id, deploymentHash: record.deploymentHash } };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = wallet.address + '.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const funded = record?.grant?.status === 'funded';
  const hasDesk = wallet && funded;
  return <main className={`onboard demo-page ${fonts}`}><header><Logo size={22} /><PoweredByHedera /></header>
    <div className="demo-frame"><section className="demo-intro"><a href="/onboard">Choose a wallet</a>
      <span className="demo-label">Hedera testnet</span><h1>{hasDesk ? 'Your desk' : record ? 'Open your wallet' : 'Create a new wallet'}</h1>
      {!hasDesk && <p>Your invitation provides {starter.hbar} test HBAR and {starter.tokens} each of mmrUSDC and mmrUSD for your LP vault.</p>}</section>
      {hasDesk && <>
        <nav className="wallet-sections" aria-label="Personal desk">
          <button type="button" aria-pressed={section === 'vault'} onClick={() => setSection('vault')}>Manage vault</button>
          <button type="button" aria-pressed={section === 'cases'} onClick={() => setSection('cases')}>Cases and agents</button>
        </nav>
        <div hidden={section !== 'vault'}><JudgeVault id={id} wallet={wallet} record={record} reload={reload} /></div>
        {section === 'cases' && <JudgeCases address={wallet.address} />}
      </>}
      <section className="demo-live"><h2>Funding wallet</h2>
        {!wallet ? <form onSubmit={open}>
          {(!record || !funded) && <label>Funding invitation<input className="judge-field" type="password" autoComplete="off" value={invite} onChange={e => changeInvite(e.target.value)} required /></label>}
          <label>{record ? 'Wallet password' : 'Choose a wallet password'}<input className="judge-field" type="password"
            autoComplete={record ? 'current-password' : 'new-password'} minLength={record ? 1 : 10} value={password} onChange={e => setPassword(e.target.value)} required /></label>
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
