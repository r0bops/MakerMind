'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatUnits } from 'ethers';
import { confirmReceipt, connectBrowserWallet, connectHashPack, matchesVaultOwner, parseDeposit, signDecisionRejection, submitOwnerAction } from '../lib/wallet.js';
import { preview as market, fallbackVault, previewTrail } from '../lib/data';
import { DecisionPanel } from './desk/decision-panel';
import EventStream from './event-stream.jsx';

const presets = [
  { id: 'guarded', name: 'Guarded', target: 50, band: 5 },
  { id: 'balanced', name: 'Balanced', target: 60, band: 5 },
  { id: 'inventory', name: 'Inventory', target: 70, band: 10 },
];
const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
const compact = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmt = (value, decimals = 6) => compact.format(Number(formatUnits(value, decimals)));
const pct = (value) => Number(value).toFixed(2) + '%';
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

function MarketChart({ chart }) {
  const canvas = useRef(null);
  useEffect(() => {
    const element = canvas.current;
    const render = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!width || !height) return;
      const scale = window.devicePixelRatio || 1;
      element.width = Math.round(width * scale);
      element.height = Math.round(height * scale);
      const ctx = element.getContext('2d');
      ctx.scale(scale, scale);
      const left = 12;
      const right = width - 56;
      const top = 20;
      const bottom = height - 33;
      const elapsed = chart.at(-1).at - chart[0].at;
      const x = (time) => left + (time - chart[0].at) / elapsed * (right - left);
      const y = (price) => top + (1.01 - price) / 0.115 * (bottom - top);
      ctx.font = '11px Inter, system-ui, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      for (const tick of [1, 0.975, 0.95, 0.925, 0.9]) {
        ctx.strokeStyle = '#e7ebe4';
        ctx.fillStyle = '#64716b';
        ctx.beginPath();
        ctx.moveTo(left, y(tick));
        ctx.lineTo(right, y(tick));
        ctx.stroke();
        ctx.fillText(tick.toFixed(3), right + 8, y(tick));
      }
      ctx.fillStyle = '#64716b';
      const ticks = width < 440 ? [0, 10, 19] : [0, 5, 11, 15, 19];
      const visited = new Set();
      ticks.forEach((index) => {
        const at = chart[index].at;
        const label = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(at);
        if (visited.has(label)) return;
        visited.add(label);
        ctx.fillText(label, Math.min(x(at), width - 88), height - 12);
      });
      const points = chart.map(({ at, observed }) => [x(at), y(Number(observed))]);
      const area = ctx.createLinearGradient(0, top, 0, bottom);
      area.addColorStop(0, 'rgba(81, 163, 118, 0.24)');
      area.addColorStop(1, 'rgba(81, 163, 118, 0.025)');
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      points.slice(1).forEach((point) => ctx.lineTo(...point));
      ctx.lineTo(points.at(-1)[0], bottom);
      ctx.lineTo(points[0][0], bottom);
      ctx.closePath();
      ctx.fillStyle = area;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      points.slice(1).forEach((point) => ctx.lineTo(...point));
      ctx.strokeStyle = '#23664d';
      ctx.lineWidth = 2.6;
      ctx.lineJoin = 'round';
      ctx.stroke();
      chart.forEach((point, i) => {
        if (!point.warning) return;
        ctx.beginPath();
        ctx.arc(...points[i], 5, 0, Math.PI * 2);
        ctx.fillStyle = '#f5ae5d';
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.8;
        ctx.stroke();
      });
    };
    render();
    const resize = new ResizeObserver(render);
    resize.observe(element);
    return () => resize.disconnect();
  }, [chart]);

  return <canvas className="market-chart" ref={canvas} role="img"
    aria-label="Hedera test pool replay. USDC fell from 0.9999 to 0.9059 USD. Two warnings preceded the range break." />;
}

function DecisionTrail({ timeline, expanded }) {
  const [selectedId, setSelectedId] = useState(null);
  const selected = timeline.find((entry) => entry.id === selectedId) ?? timeline[0];
  if (!selected) return null;
  const rows = expanded ? timeline : timeline.slice(0, 2);
  return <section className="card trail">
    <div className="section-head"><div><h2>Decision trail</h2><p>Risk verdicts and settled actions</p></div>
      <span className="tag">{selected.verified ? 'HCS indexed' : 'Receipt snapshot'}</span>
    </div>
    <div className="trail-grid">
      <div className="trail-list">
        {rows.map((entry) => <button type="button" className={entry.id === selected.id ? 'trail-entry active' : 'trail-entry'}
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
  const [tab, setTab] = useState('overview');
  const [presetId, setPresetId] = useState('balanced');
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
  const preset = presets.find(({ id }) => id === presetId) ?? presets[1];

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
      const saved = localStorage.getItem('makermind.owner-preset');
      if (presets.some(({ id }) => id === saved)) setPresetId(saved);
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

  const [base, quote] = vault.assets;
  const balancesKnown = base.balance !== null && quote.balance !== null;
  const baseValue = balancesKnown ? Number(formatUnits(base.balance, base.decimals)) * Number(formatUnits(market.mark, 6)) : 0;
  const quoteValue = balancesKnown ? Number(formatUnits(quote.balance, quote.decimals)) : 0;
  const total = baseValue + quoteValue;
  const share = total > 0 ? 100 * baseValue / total : 0;
  const mode = vault.live ? vault.withdrawOnly ? 'Withdraw-only' : 'Delegated' : balancesKnown ? 'Testnet snapshot' : 'Waiting for testnet';
  const vaultNote = vault.live ? 'Live Hedera testnet state' : balancesKnown ? 'Recorded balances while live data loads' : 'Vault balances are unavailable';
  const budgetStatus = share < preset.target - preset.band || share > preset.target + preset.band ? 'Outside preview band' : 'Inside preview band';
  const token = vault.assets.find(({ id }) => id === assetId);
  const disabled = !isOwner || busy || Boolean(pending);

  return <>
    <header className="topbar">
      <div className="shell topbar-inner">
        <strong>{personalWallet ? 'Personal wallet' : 'Owner wallet'}</strong>
        {!personalWallet && <nav className="navigation" aria-label="Dashboard">
          <button type="button" className={tab === 'overview' ? 'nav-active' : ''} onClick={() => setTab('overview')} aria-current={tab === 'overview' ? 'page' : undefined}>Overview</button>
          <button type="button" className={tab === 'trail' ? 'nav-active' : ''} onClick={() => setTab('trail')} aria-current={tab === 'trail' ? 'page' : undefined}>Decision trail</button>
          <button type="button" className={tab === 'activity' ? 'nav-active' : ''} onClick={() => setTab('activity')} aria-current={tab === 'activity' ? 'page' : undefined}>Agent activity</button>
          <a href="/shadow-report">Shadow report</a>
        </nav>}
        <div className="top-actions">
          <span className="network"><i />Hedera testnet</span>
          {personalWallet ? <span className="network">{short(wallet.address)}</span> : <button type="button" className="button wallet-button" onClick={wallet ? disconnect : () => setChoice(true)}>
            {wallet ? short(wallet.accountId ?? wallet.address) + ' · Disconnect' : 'Connect wallet'}
          </button>}
        </div>
      </div>
    </header>
    <main className="shell main">
      <div className="page-head">
        <div><div className="breadcrumb">Owner workspace <span>/</span> Vault {vault.vault}</div>
          <h1>{personalWallet ? 'Decisions' : tab === 'trail' ? 'Decision trail' : tab === 'activity' ? 'Agent activity' : 'Mandate overview'}</h1></div>
        <div className="head-actions">
          <button type="button" className="button secondary" disabled={refreshing} onClick={async () => {
            setRefreshing(true); await refresh(undefined, true); setRefreshing(false);
          }}>{refreshing ? 'Refreshing…' : 'Refresh'}</button>
          {!personalWallet && <button type="button" className="button primary" disabled={disabled} onClick={() => { setFeedback(null); setAction('deposit'); }}>Deposit</button>}
        </div>
      </div>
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
        ? <DecisionPanel owner={vault.owner} vault={vault.vault} />
        : <p role="status">Waiting for a verified read of your vault.</p>)}
      {decision && <section className="card decision-approval" aria-label="Owner decision approval" data-testid="decision-approval">
        <div className="section-head"><div><h2>Decision approval</h2><p>Exact terms, independent of the chat</p></div>
          <span className={'tag ' + (decision.status === 'settled' ? 'good' : '')}>{decision.status}</span></div>
        <p><b>{decision.proposal?.summary ?? 'Reduce liquidity'}</b></p>
        <dl className="decision-terms">
          <div><dt>Decision</dt><dd>{decision.id}</dd></div>
          <div><dt>Owner</dt><dd>{decision.owner}{decision.owner !== vault.owner ? ' · wrong owner for this vault' : ' · verified'}</dd></div>
          <div><dt>Vault / network</dt><dd>{decision.vault} · {decision.network}</dd></div>
          <div><dt>Terms</dt><dd>serial {decision.terms.serial} · liquidity {decision.terms.liquidity} · nonce {decision.terms.nonce} · deadline {new Date(Number(decision.terms.deadline) * 1000).toISOString()}</dd></div>
          <div><dt>Terms hash</dt><dd>{decision.termsHash}</dd></div>
          <div><dt>Score / verdict</dt><dd>{decision.scores?.output?.expectedNet} · {decision.verdict?.status} · {decision.verdict?.reason}</dd></div>
          <div><dt>Quant fingerprint</dt><dd>{decision.quant?.sha256} @ {decision.quant?.commit}</dd></div>
        </dl>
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
      {personalWallet ? null : tab === 'overview' ? <>
        <section className="metrics" aria-label="Vault summary">
          <div className="card metric"><div className="metric-head"><span>Vault status</span><span className="metric-icon" aria-hidden="true">◇</span></div>
            <strong>{mode}</strong><p>{vaultNote}</p></div>
          <div className="card metric"><div className="metric-head"><span>Base asset exposure</span><span className="metric-icon" aria-hidden="true">◒</span></div>
            <strong>{balancesKnown ? pct(share) : '—'}</strong><p>Valued at the recorded {formatUnits(market.mark, 6)} USD reference</p></div>
          <div className="card metric"><div className="metric-head"><span>Vault balances</span><span className="metric-icon" aria-hidden="true">▤</span></div>
            <strong>{balancesKnown ? money.format(total) : '—'}</strong><p>Idle inventory · replay valuation</p></div>
        </section>
        <div className="overview-grid">
          <section className="card chart-card">
            <div className="section-head"><div><h2>USDC depeg replay</h2><p>Kraken USDC/USD · Mar 10–13, 2023</p></div><span className="tag">Historical</span></div>
            <MarketChart chart={market.chart} />
            <div className="chart-legend"><span><i />Test pool price</span><span><i />In-range withdrawal</span></div>
          </section>
          <section className="card mandate-card">
            <div className="section-head"><div><h2>Mandate</h2><p>Exposure preset</p></div><span className="tag">Preview</span></div>
            <div className="preset-picker" aria-label="Exposure preset">
              {presets.map((item) => <button key={item.id} type="button" aria-pressed={presetId === item.id} onClick={() => {
                setPresetId(item.id);
                try { localStorage.setItem('makermind.owner-preset', item.id); } catch { /* Browser storage may be unavailable. */ }
              }}>{item.name}</button>)}
            </div>
            <div className="band-label"><span>Base asset band</span><strong>{preset.target - preset.band}%–{preset.target + preset.band}%</strong></div>
            <div className="band-track" aria-label={balancesKnown ? 'Current base share ' + pct(share) : 'Current base share unavailable'}>
              <span className="band-range" style={{ left: (preset.target - preset.band) + '%', width: preset.band * 2 + '%' }} />
              {balancesKnown && <span className="band-point" style={{ left: Math.max(0.5, Math.min(99.5, share)) + '%' }} />}
            </div>
            <p className="band-note">{balancesKnown ? budgetStatus + ' · ' : ''}Owner approval still sets execution terms.</p>
            <div className="vault-balances">
              {vault.assets.map(({ id, symbol, decimals, balance }) => <div key={id}>
                <span>{symbol}</span><strong>{balance === null ? '—' : fmt(balance, decimals)}</strong></div>)}
              <div><span>Active liquidity</span><strong>{vault.liquidity === null ? '—' : compact.format(Number(vault.liquidity)) + ' units'}</strong></div>
            </div>
            <button type="button" className="button pause-button" disabled={disabled || !vault.executor} onClick={() => {
              setFeedback(null);
              setAction('pause');
            }}>{vault.live && !vault.executor ? 'Executor revoked' : 'Pause desk'}</button>
            {!wallet && <p className="wallet-hint">Connect the owner wallet to deposit or pause.</p>}
          </section>
          <section className="card benchmark-card">
            <div className="section-head"><div><h2>Value compared with holding</h2><p>March 11 range break · replay estimates in USD</p></div><span className="tag">After stated costs</span></div>
            <div className="benchmark-rows">
              {market.holding.map(({ name, value, tone }) => <div className="benchmark-row" key={name}>
                <span>{name}</span><div className="benchmark-track"><span className={tone} style={{ width: (100 * value / market.holding[0].value) + '%' }} /></div>
                <strong>{money.format(value)}</strong>
              </div>)}
            </div>
            <p className="metric-note">Static range assumes zero fee income.</p>
          </section>
        </div>
        <DecisionTrail timeline={timeline} expanded={false} />
      </> : tab === 'trail' ? <DecisionTrail timeline={timeline} expanded /> : <EventStream paymentCap={0.025} />}
      <footer className="footer"><span>MakerMind</span><span>Hedera testnet · Mock assets · Recorded market data</span></footer>
    </main>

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
