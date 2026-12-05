'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatUnits } from 'ethers';
import { confirmReceipt, connectBrowserWallet, connectHashPack, matchesVaultOwner, parseDeposit, signDecisionRejection, submitOwnerAction } from '../lib/wallet.js';
import { preview as market, fallbackVault, previewTrail } from '../lib/data';
import { DecisionPanel } from './desk/decision-panel';
import EventStream from './event-stream.jsx';

const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
const compact = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const fmt = (value, decimals = 6) => compact.format(Number(formatUnits(value, decimals)));
const short = (value) => value?.length > 19 ? value.slice(0, 8) + '…' + value.slice(-6) : value;
const pendingKey = 'makermind.owner-transaction';
const receiptError = (error) => error?.code === 4001 || error?.code === 'ACTION_REJECTED'
  ? 'You declined the wallet request.' : error?.message || 'The wallet request failed.';

function useDialogFocus(open, dismiss) {
  const onDismiss = useRef(dismiss);
  useEffect(() => { onDismiss.current = dismiss; }, [dismiss]);
  useEffect(() => {
    if (!open) return;
    const outside = document.activeElement;
    const dialog = document.querySelector('[role="dialog"]');
    const controls = () => Array.from(dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]'));
    controls()[0]?.focus();
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); onDismiss.current(); }
      if (event.key !== 'Tab') return;
      const eligible = controls();
      const first = eligible[0];
      const last = eligible.at(-1);
      if (!eligible.includes(document.activeElement) || (event.shiftKey && document.activeElement === first) ||
          (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      outside?.focus();
    };
  }, [open]);
}

function DecisionTrail({ timeline }) {
  const [selectedId, setSelectedId] = useState(null);
  const selected = timeline.find((entry) => entry.id === selectedId) ?? timeline[0];
  if (!selected) return null;
  return <section className="card trail">
    <div className="section-head"><div><h2>Decision trail</h2><p>Risk verdicts and settled actions</p></div>
      <span className="tag">{selected.verified ? 'HCS indexed' : 'Receipt snapshot'}</span>
    </div>
    <div className="trail-grid">
      <div className="trail-list">
        {timeline.map((entry) => <button type="button" className={entry.id === selected.id ? 'trail-entry active' : 'trail-entry'}
          key={entry.id} onClick={() => setSelectedId(entry.id)} aria-pressed={entry.id === selected.id}>
          <span className="timeline-dot" aria-hidden="true">↘</span>
          <span><strong>{entry.name}</strong><small>{entry.market}</small></span>
          <span className="trail-verdict">{entry.status}</span>
        </button>)}
      </div>
      <div className="decision-detail">
        <h3>{selected.name}</h3>
        <p>{selected.details ?? 'View the source messages and transaction on Hedera testnet.'}</p>
        {selected.alternatives?.length > 0 && <table className="alternatives"><caption>Decision alternatives</caption>
          <thead><tr><th scope="col">Choice</th><th scope="col">vs holding</th><th scope="col">Verdict</th></tr></thead>
          <tbody>{selected.alternatives.map(({ id, versusHold, outcome }) => <tr key={id}>
            <td>{id === 'keep-position' ? 'Keep position' : 'Reduce ' + id.split('-')[1] + '%'}</td>
            <td>{money.format(Number(formatUnits(versusHold, 6)))}</td>
            <td>{outcome === 'MANDATE_SIZE_LIMIT' ? 'Vetoed · size limit' : outcome}</td>
          </tr>)}</tbody>
        </table>}
        <div className="trace-links">
          <a href={selected.links.proposal} target="_blank" rel="noreferrer">Proposal ↗</a>
          <a href={selected.links.verdict} target="_blank" rel="noreferrer">Risk verdict ↗</a>
          <a href={selected.receipt} target="_blank" rel="noreferrer">HashScan ↗</a>
        </div>
      </div>
    </div>
  </section>;
}

export default function Dashboard({ selectedVault, decisionId, selectedOwner, personalWallet, connectedWallet, setWallet }) {
  const [vault, setVault] = useState(() => fallbackVault(selectedVault));
  const [timeline, setTimeline] = useState(previewTrail);
  const wallet = personalWallet || connectedWallet;
  const [showActivity, setShowActivity] = useState(false);
  const [choice, setChoice] = useState(false);
  const [pairing, setPairing] = useState(null);
  const [connecting, setConnecting] = useState(null);
  const [action, setAction] = useState(null);
  const [assetId, setAssetId] = useState(market.assets[0].id);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [decision, setDecision] = useState(null);
  const [pendingApproval, setPendingApproval] = useState(null);
  const decisionLock = useRef(false);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState(null);
  const connectAttempt = useRef(0);
  const provider = useRef(null);
  const actionLock = useRef(false);
  const receiptLock = useRef(false);
  const isOwner = matchesVaultOwner(wallet, vault);
  const refresh = useCallback(async (signal, notify = false) => {
    try {
      const response = await fetch(`/api/vault${selectedVault ? `?vault=${encodeURIComponent(selectedVault)}` : ''}`, { signal, cache: 'no-store' });
      if (!response.ok) throw new Error('Vault data is unavailable.');
      const body = await response.json();
      setVault(body.vault);
      setTimeline(body.timeline);
      if (notify && !body.vault.live) setFeedback({ type: 'error', message: 'The live vault read failed. Owner controls are paused until a testnet read succeeds.' });
      return body.vault;
    } catch (error) {
      if (error.name !== 'AbortError') {
        setVault((previous) => ({ ...previous, live: false }));
        if (notify) setFeedback({ type: 'error', message: 'Cannot reach Hedera testnet. Try refreshing.' });
      }
      return null;
    }
  }, [selectedVault]);

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal);
    const interval = setInterval(() => refresh(controller.signal), 45000);
    try {
      const stored = localStorage.getItem(pendingKey);
      if (stored) setPending(JSON.parse(stored));
    } catch { /* Browser storage may be unavailable. */ }
    return () => { clearInterval(interval); controller.abort(); };
  }, [refresh]);

  useEffect(() => {
    const id = decisionId;
    if (!id) return undefined;
    let stop = false;
    const owner = selectedOwner || vault.owner;
    const load = async () => {
      if (!owner) return;
      try {
        const response = await fetch(`/api/desk/decisions?id=${encodeURIComponent(id)}&owner=${encodeURIComponent(owner)}`, { cache: 'no-store' });
        const body = await response.json();
        if (stop) return;
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        setDecision(body.decision);
        if (!body.decision) setDecisionError('Decision unavailable for this owner.');
        if (body.decision?.status === 'pending-approval') {
          try {
            const pendingId = localStorage.getItem('makermind.decision-approval:' + id);
            if (pendingId) setPendingApproval(pendingId);
          } catch { /* Browser storage may be unavailable. */ }
        }
      } catch (reason) { if (!stop) setDecisionError(reason.message); }
    };
    load();
    const timer = setInterval(load, 10_000);
    return () => { stop = true; clearInterval(timer); };
  }, [vault.owner, decisionId, selectedOwner]);

  async function connect(kind) {
    const attempt = ++connectAttempt.current;
    setFeedback(null);
    setConnecting(kind);
    try {
      const connected = kind === 'browser' ? await connectBrowserWallet()
        : await connectHashPack(projectId, (pair) => {
          if (connectAttempt.current === attempt) setPairing(pair);
        }, (item) => { provider.current = item; });
      if (attempt !== connectAttempt.current) {
        if (connected.kind === 'native') await connected.provider.disconnect();
        return;
      }
      setWallet(connected);
      setChoice(false);
    } catch (error) {
      if (attempt === connectAttempt.current) setFeedback({ type: 'error', message: receiptError(error) });
    } finally {
      if (attempt === connectAttempt.current) {
        setConnecting(null);
        setPairing(null);
      }
    }
  }

  function closeWalletMenu() {
    connectAttempt.current++;
    if (connecting === 'native') provider.current?.abortPairingAttempt?.();
    setPairing(null);
    setConnecting(null);
    setChoice(false);
  }

  useDialogFocus(choice || Boolean(action), () => {
    if (choice) closeWalletMenu();
    else if (!busy) setAction(null);
  });

  async function disconnect() {
    try {
      if (wallet?.kind === 'native') await wallet.provider.disconnect();
      setWallet(null);
      setAction(null);
    } catch (error) {
      setFeedback({ type: 'error', message: receiptError(error) });
    }
  }

  async function track(ownerAction) {
    if (receiptLock.current) return;
    receiptLock.current = true;
    setBusy(true);
    try {
      const receipt = await confirmReceipt(ownerAction.id);
      if (receipt.status === 'pending') {
        setFeedback({ type: 'info', message: 'Submitted. Waiting for the testnet receipt before allowing another action.' });
        return;
      }
      setFeedback(receipt.status === 'success'
        ? { type: 'success', message: ownerAction.type === 'pause' ? 'Executor access revoked.' : 'Deposit confirmed in vault custody.', link: receipt.link }
        : { type: 'error', message: 'Hedera rejected the transaction. ' + receipt.result, link: receipt.link });
      if (receipt.status === 'success') await refresh(undefined, false);
      setPending(null);
      try { localStorage.removeItem(pendingKey); } catch { /* Browser storage may be unavailable. */ }
    } finally {
      setBusy(false);
      receiptLock.current = false;
    }
  }

  async function confirmAction(event) {
    event.preventDefault();
    if (actionLock.current || !action || pending) return;
    actionLock.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const latest = await refresh();
      if (!latest?.live) throw new Error('Refresh the live vault before signing.');
      const asset = latest.assets.find(({ id }) => id === assetId);
      const units = action === 'deposit' ? parseDeposit(amount, asset.decimals) : undefined;
      const id = await submitOwnerAction(wallet, latest, { type: action, asset, units });
      const record = { id, type: action };
      setPending(record);
      setAction(null);
      setAmount('');
      try { localStorage.setItem(pendingKey, JSON.stringify(record)); } catch { /* Browser storage may be unavailable. */ }
      await track(record);
    } catch (error) {
      setFeedback({ type: 'error', message: receiptError(error) });
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  }

  const verifiedDecision = decision?.proposal?.source === 'verified-testnet-operator';
  const correctVault = verifiedDecision && decision.owner === vault.owner && decision.vault === vault.vault &&
    decision.network === 'hedera:testnet';

  async function recordApproval(transactionId) {
    const storageKey = 'makermind.decision-approval:' + decision.id;
    const receipt = await confirmReceipt(transactionId);
    if (receipt.status === 'pending') throw new Error('Approval is pending. Check the same transaction again.');
    if (receipt.status === 'failed') {
      try { localStorage.removeItem(storageKey); } catch { /* Browser storage may be unavailable. */ }
      setPendingApproval(null);
      throw new Error('The owner approval transaction failed on Hedera.');
    }
    const response = await fetch('/api/desk/decisions', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ intent: 'approve', id: decision.id, owner: decision.owner, termsHash: decision.termsHash, transactionId }) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? `Approval record returned HTTP ${response.status}`);
    setDecision(body.decision);
    setFeedback({ type: 'success', message: 'Owner approval recorded for the exact decision terms.', link: receipt.link });
    try { localStorage.removeItem(storageKey); } catch { /* Browser storage may be unavailable. */ }
    setPendingApproval(null);
  }

  async function approveDecision() {
    if (decisionLock.current || !correctVault || decision.status !== 'pending-approval') return;
    if (!pendingApproval && (!isOwner || decision.expired)) return;
    decisionLock.current = true;
    setDecisionBusy(true);
    setDecisionError(null);
    try {
      let transactionId = pendingApproval;
      if (!transactionId) {
        const latest = await refresh();
        if (!latest?.live || latest.vault !== decision.vault || latest.owner !== decision.owner || latest.withdrawOnly) {
          throw new Error('The selected vault must be active and match the decision before signing.');
        }
        transactionId = await submitOwnerAction(wallet, latest, { type: 'approveReduction', decisionId: decision.id,
          nonce: decision.terms.nonce, terms: decision.terms });
        setPendingApproval(transactionId);
        try { localStorage.setItem('makermind.decision-approval:' + decision.id, transactionId); } catch { /* Browser storage may be unavailable. */ }
      }
      await recordApproval(transactionId);
    } catch (error) {
      setDecisionError(receiptError(error));
    } finally {
      decisionLock.current = false;
      setDecisionBusy(false);
    }
  }

  async function rejectDecision() {
    if (decisionLock.current || !correctVault || !isOwner || pendingApproval || decision.status !== 'pending-approval') return;
    decisionLock.current = true;
    setDecisionBusy(true);
    setDecisionError(null);
    try {
      const signature = await signDecisionRejection(wallet, vault, decision);
      const response = await fetch('/api/desk/decisions', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ intent: 'reject', id: decision.id, owner: decision.owner, signature }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? `Reject record returned HTTP ${response.status}`);
      setDecision(body.decision);
      setFeedback({ type: 'info', message: 'Decision rejected.' });
    } catch (error) {
      setDecisionError(receiptError(error));
    } finally {
      decisionLock.current = false;
      setDecisionBusy(false);
    }
  }

  const balancesKnown = vault.assets.every(asset => asset.balance !== null);
  const mode = vault.live ? (vault.withdrawOnly ? 'Withdraw-only' : 'Delegated') : (balancesKnown ? 'Testnet snapshot' : 'Waiting for testnet');
  const token = vault.assets.find(({ id }) => id === assetId);
  const disabled = !isOwner || busy || Boolean(pending);

  return <>
    <div className="owner-body">
      <div className="owner-context"><span>Hedera testnet</span><span>Vault {vault.vault}</span></div>
      {!personalWallet && !decisionId && <section aria-label="Vault balances" className="owner-balances">
        <div className="owner-row"><h3>Vault balances</h3><span className="tag">{mode}</span></div>
        <dl>{vault.assets.map(({ id, symbol, decimals, balance }) => <div key={id}>
          <dt>{symbol || id}</dt><dd>{balance === null ? '—' : fmt(balance, decimals)}</dd>
        </div>)}</dl>
        <div className="owner-row"><small>{vault.live ? 'Live testnet balances' : balancesKnown ? 'Recorded testnet balances' : 'Balances unavailable'}</small>
          <button className="text-button" disabled={refreshing} onClick={async () => {
            setRefreshing(true); await refresh(undefined, true); setRefreshing(false);
          }}>{refreshing ? 'Refreshing…' : 'Refresh'}</button></div>
      </section>}
      {!personalWallet && <div className="owner-actions">
        {wallet && !decisionId && <>
          <button type="button" className="button primary" disabled={disabled} onClick={() => { setFeedback(null); setAction('deposit'); }}>Deposit</button>
          <button type="button" className="button secondary" disabled={disabled || !vault.executor} onClick={() => {
            setFeedback(null); setAction('pause');
          }}>{vault.live && !vault.executor ? 'Executor revoked' : 'Pause desk'}</button>
        </>}
        <button type="button" className={wallet ? 'text-button' : 'button primary'} onClick={wallet ? disconnect : () => setChoice(true)}>
          {wallet ? short(wallet.accountId ?? wallet.address) + ' · Disconnect' : 'Connect wallet'}
        </button>
      </div>}
      {wallet && !isOwner && <div className="notice notice-info">{vault.owner
        ? 'This wallet can view the dashboard. Owner actions require account ' + vault.owner + '.'
        : 'Owner actions become available after the vault owner is verified on testnet.'}</div>}
      {feedback && <div className={'notice notice-' + feedback.type} role={feedback.type === 'error' ? 'alert' : 'status'}>
        <span>{feedback.message}</span>{feedback.link && <a href={feedback.link} target="_blank" rel="noreferrer">View transaction ↗</a>}
      </div>}
      {pending && <div className="notice notice-info"><span>Transaction pending · {short(pending.id)}</span>
        <button type="button" className="text-button" onClick={() => track(pending)} disabled={busy}>Check receipt</button></div>}
      {decisionId && !decision && <p role="status">{decisionError || 'Loading decision…'}</p>}
      {personalWallet && !decisionId && (isOwner
        ? <DecisionPanel compactView owner={vault.owner} vault={vault.vault} />
        : <p role="status">Waiting for a verified read of your vault.</p>)}
      {decision && <section className="card decision-approval" aria-label="Owner decision approval" data-testid="decision-approval">
        <div className="owner-row"><h3>{decision.proposal?.summary ?? 'Reduce liquidity'}</h3><span className="tag">{decision.status}</span></div>
        <dl className="owner-terms">
          <div><dt>Position</dt><dd>#{decision.terms.serial}</dd></div>
          <div><dt>Liquidity to remove</dt><dd>{decision.terms.liquidity} units</dd></div>
          <div><dt>Minimum received</dt><dd>{[decision.terms.amount0Min, decision.terms.amount1Min].map((min, index) => {
            const asset = vault.assets[index];
            return asset && min != null ? formatUnits(min, asset.decimals) + ' ' + (asset.symbol || asset.id) : 'Unavailable';
          }).join(' / ')}</dd></div>
          <div><dt>Expires</dt><dd>{new Date(Number(decision.terms.deadline) * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC')}</dd></div>
        </dl>
        <details className="owner-details"><summary>Verification details</summary><dl className="owner-terms">
          <div><dt>Decision</dt><dd>{decision.id}</dd></div>
          <div><dt>Owner</dt><dd>{decision.owner}</dd></div>
          <div><dt>Vault / network</dt><dd>{decision.vault} · {decision.network}</dd></div>
          <div><dt>Nonce</dt><dd>{decision.terms.nonce}</dd></div>
          <div><dt>Terms hash</dt><dd>{decision.termsHash}</dd></div>
          <div><dt>Score / verdict</dt><dd>{decision.scores?.output?.expectedNet} · {decision.verdict?.status} · {decision.verdict?.reason}</dd></div>
          <div><dt>Quant fingerprint</dt><dd>{decision.quant?.sha256} @ {decision.quant?.commit}</dd></div>
        </dl></details>
        {decisionError && <p className="dialog-error" role="alert">{decisionError}</p>}
        {decision.status === 'pending-approval' && <div className="dialog-actions">
          <button type="button" className="button primary" disabled={!correctVault || decisionBusy || (!pendingApproval && (!isOwner || decision.expired || vault.withdrawOnly))}
            onClick={approveDecision} data-testid="approve-decision">{decisionBusy ? 'Checking approval…' : pendingApproval ? 'Check approval receipt' : 'Approve exact terms in wallet'}</button>
          <button type="button" className="button secondary" disabled={!correctVault || !isOwner || wallet?.kind === 'native' || decisionBusy || !!pendingApproval} onClick={rejectDecision} data-testid="reject-decision">Reject decision</button>
        </div>}
        {wallet?.kind === 'native' && decision.status === 'pending-approval' && <p>Recording a rejection requires the owner’s EVM browser wallet.</p>}
        {decision.status === 'approved' && <p className="notice notice-info" role="status">Owner approval is recorded. The restricted executor still rechecks the vault mandate and expiry; this page cannot sign for it.</p>}
        {decision.status === 'submitted' && <p className="notice notice-info" role="status">Submitted. The receipt is not final yet; the decision stays pending until a terminal receipt exists.</p>}
        {decision.status === 'settled' && <p className="notice notice-success" role="status">Settled with a terminal receipt.
          {decision.receipt?.transactionId && <a href={`https://hashscan.io/testnet/transaction/${decision.receipt.transactionId}`} target="_blank" rel="noreferrer"> View receipt ↗</a>}</p>}
        {['vetoed', 'rejected', 'expired', 'failed'].includes(decision.status) && <p className="notice notice-error" role="alert">No submission is allowed. Authoritative state: {decision.status}.</p>}
      </section>}
      {!personalWallet && !decisionId && <>
        {timeline.length > 0 && <details className="owner-details"><summary>Decision trail</summary><DecisionTrail timeline={timeline} /></details>}
        <details className="owner-details" onToggle={event => setShowActivity(event.currentTarget.open)}>
          <summary>Agent activity</summary>{showActivity && <EventStream title="Agent activity" paymentCap={0.025} />}
        </details>
      </>}
    </div>

    {choice && <div className="overlay" onClick={closeWalletMenu}><div className="dialog" role="dialog" aria-modal="true" aria-labelledby="connect-title" onClick={(e) => e.stopPropagation()}>
      <button type="button" className="close" aria-label="Close wallet dialog" onClick={closeWalletMenu}>×</button>
      <h2 id="connect-title">Connect a testnet wallet</h2>
      {pairing ? <>
        <img src={pairing.qr} alt="WalletConnect QR code for HashPack" width="220" height="220" className="pairing-qr" />
        <p>Scan with HashPack and select a Hedera testnet account.</p>
        <button type="button" className="button secondary" onClick={() => navigator.clipboard.writeText(pairing.uri).catch(() => {})}>Copy pairing link</button>
      </> : <>
        <p>Only the vault owner can deposit assets or revoke the executor.</p>
        <div className="dialog-actions">
          <button type="button" className="button primary" disabled={Boolean(connecting)} onClick={() => connect('native')}>{connecting === 'native' ? 'Opening HashPack…' : 'HashPack'}</button>
          <button type="button" className="button secondary" disabled={Boolean(connecting)} onClick={() => connect('browser')}>{connecting === 'browser' ? 'Connecting…' : 'Browser wallet'}</button>
        </div>
      </>}
      {feedback?.type === 'error' && <p className="dialog-error" role="alert">{feedback.message}</p>}
    </div></div>}

    {action && <div className="overlay" onClick={() => { if (!busy) setAction(null); }}>
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="action-title" onClick={(e) => e.stopPropagation()} onSubmit={confirmAction}>
        <button type="button" className="close" aria-label="Close action dialog" disabled={busy} onClick={() => setAction(null)}>×</button>
        <h2 id="action-title">{action === 'deposit' ? 'Deposit to vault' : 'Pause the desk'}</h2>
        <p>{action === 'deposit' ? 'The deposit stays idle in vault ' + vault.vault + '.' : 'Revoke the executor for vault ' + vault.vault + '. The owner can still withdraw.'}</p>
        {action === 'deposit' && <div className="form-fields">
          <label>Asset<select value={assetId} onChange={(event) => setAssetId(event.target.value)}>
            {vault.assets.map(({ id, symbol }) => <option key={id} value={id}>{symbol}</option>)}</select></label>
          <label>Amount<input name="amount" value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder="0.00" autoComplete="off" required /></label>
          <p>{token?.symbol} · Hedera testnet mock asset</p>
        </div>}
        {feedback?.type === 'error' && <p className="dialog-error" role="alert">{feedback.message}</p>}
        <div className="dialog-actions"><button type="submit" className="button primary" disabled={busy}>{busy ? 'Waiting for wallet…' : 'Confirm in wallet'}</button></div>
      </form>
    </div>}
  </>;
}
