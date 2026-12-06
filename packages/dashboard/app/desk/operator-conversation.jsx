'use client';

import { useEffect, useState } from 'react';

async function request(fields, signal) {
  const response = await fetch('/desk-conversation', fields ? {
    method: 'POST', body: new URLSearchParams(fields), signal,
  } : { cache: 'no-store', signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(data.error || 'A desk operation is in progress. Check again when it finishes.');
  return data;
}

export default function OperatorConversation({ desk, book, selected, paperBusy, onMessage }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [review, setReview] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [expanded, setExpanded] = useState(null);
  useEffect(() => {
    const ctl = new AbortController();
    request(null, ctl.signal).then(setState).catch(e => { if (!ctl.signal.aborted) setError(e.message); });
    return () => ctl.abort();
  }, [desk.revision]);

  useEffect(() => {
    if (!playing || paperBusy || !state?.proof) return;
    const messages = state.proof.messages;
    const show = msg => { setExpanded(msg.at); onMessage(msg); };
    show(messages[0]);
    const reply = setTimeout(() => show(messages[1]), 8500);
    const end = setTimeout(() => setPlaying(false), 17000);
    return () => { clearTimeout(reply); clearTimeout(end); onMessage(null); };
  }, [playing, paperBusy, state?.proof, onMessage]);

  async function update(action) {
    setError(''); setBusy(action); setReview(false);
    try {
      if (action === 'fund') {
        const provider = window.ethereum;
        if (!provider?.request) throw Error('Send HBAR to the Analyst address below from your Hedera wallet.');
        const address = state.address;
        const lock = 'makermind.chat.funding.' + address;
        const transfer = async () => {
          const prior = localStorage.getItem(lock);
          if (prior) {
            const tx = await provider.request({ method: 'eth_getTransactionReceipt', params: [prior] });
            if (!tx) throw Error('Your previous funding transfer is pending. Check funding again shortly.');
            if (tx.status === '0x1') {
              setReceipt(prior);
              setState(await request());
              return;
            }
            localStorage.removeItem(lock);
          }
          const [from] = await provider.request({ method: 'eth_requestAccounts' });
          if (await provider.request({ method: 'eth_chainId' }) !== '0x127') await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x127' }] });
          if (!from || await provider.request({ method: 'eth_chainId' }) !== '0x127') throw Error('Select Hedera mainnet in your wallet.');
          if (from.toLowerCase() !== state.ownerAddress.toLowerCase()) throw Error('Select the saved owner wallet.');
          const balance = BigInt(await provider.request({ method: 'eth_getBalance', params: [address, 'latest'] }));
          const shortfall = 2500000000000000000n - balance;
          if (shortfall > 0n) {
            const hash = await provider.request({ method: 'eth_sendTransaction', params: [{ from, to: address, value: '0x' + shortfall.toString(16) }] });
            localStorage.setItem(lock, hash); setReceipt(hash);
          }
          setState(await request());
        };
        if (navigator.locks) await navigator.locks.request(lock, transfer); else await transfer();
      } else if (action === 'publish') {
        const { proof } = await request({ action, revision: desk.revision, decision: review });
        setState(old => ({ ...old, proof, setup: true, pending: null }));
      } else setState(await request(action === 'prepare' ? { action, revision: desk.revision } : null));
    } catch (e) { setError(e.message); }
    finally { setBusy(''); }
  }

  const proof = state?.proof;
  const actor = selected === 'Analyst' ? proof?.identities[0] : selected === 'Risk Officer' ? proof?.identities[1] : null;
  const disabled = Boolean(busy || paperBusy || playing);
  const funded = state?.setup || Boolean(state?.pending && state?.analyst) || state?.balanceTinybar >= 250_000_000;
  return <section id="mainnet-conversation" className="mainnet-chat" aria-label="Mainnet conversation">
    <header><b>Mainnet conversation</b>{proof && <small>HCS · published step {proof.step}</small>}</header>
    {actor && <a className="chat-identity" href={actor.url} target="_blank" rel="noreferrer">{selected} identity · {actor.id} ↗</a>}
    {!actor && selected === 'Analyst' && state?.analyst && <a href={'https://hashscan.io/mainnet/account/' + state.analyst} target="_blank" rel="noreferrer">Analyst account · {state.analyst} ↗</a>}
    {selected === 'Executor' && <a href={'https://hashscan.io/mainnet/account/' + encodeURIComponent(desk.agent)} target="_blank" rel="noreferrer">Configured executor account ↗</a>}
    {selected === 'Quant' && <small>Quant scores locally. The Analyst publishes the proposal.</small>}
    {proof && <button disabled={Boolean(busy || paperBusy)} onClick={() => setPlaying(old => !old)}>{playing ? 'Stop replay' : 'Replay mainnet conversation'}</button>}
    {proof && <div>{proof.messages.map((msg, i) => <div key={msg.at} className="chat-message">
      <button aria-expanded={expanded === msg.at} onClick={() => { setExpanded(expanded === msg.at ? null : msg.at); }}>
        <b>{msg.body.role} → {msg.body.to}</b><span>#{msg.sequence} · {i ? msg.body.verdict : msg.body.action}</span></button>
      {expanded === msg.at && <div><p>{i ? msg.body.reason + ' · Reply to #' + msg.body.proposalSequence : 'Paper ' + msg.body.action + ' · ' + msg.body.paperUsdcPerWeth.toFixed(2) + ' USDC/WETH'}</p>
        <a href={msg.messageUrl} target="_blank" rel="noreferrer">Mainnet message ↗</a>{' · '}
        <a href={msg.txUrl} target="_blank" rel="noreferrer">HCS transaction ↗</a></div>}
    </div>)}</div>}
    {!state?.prepared ? <><small>Create two local signing keys for the Analyst and Risk Officer.</small>
      <button disabled={disabled || !state} onClick={() => update('prepare')}>Set up mainnet conversation</button></> :
      !funded ? <><p>Top up the Analyst to 2.5 HBAR for setup and message fees. Both signing keys stay in this browser’s private local server folder.</p><code>{state.address}</code>
        <button disabled={disabled} onClick={() => update('fund')}>Review funding to {state.target} HBAR</button>
        {receipt && <a href={'https://hashscan.io/mainnet/transaction/' + receipt} target="_blank" rel="noreferrer">Funding transaction ↗</a>}
        <button disabled={disabled} onClick={() => update('check')}>Check funding</button></> :
      (state.pending || (book?.step && book.id !== proof?.decision)) ? <>{review && review === (state.pending || book?.id) ?
        <>{book?.id === review && <p>Step {book.step} · {book.history.at(-1).scenario} · {book.history.at(-1).choice} · Risk {book.history.at(-1).verdict}</p>}
        <small>{!state.setup && 'First use creates a topic and a Risk account (fee cap 1 HBAR each), and gives Risk 0.2 HBAR. '}Two public messages contain the paper scenario, price, action and risk verdict. Fee cap 0.1 HBAR per message.</small>
        <button disabled={disabled} onClick={() => update('publish')}>Confirm mainnet publication</button>
        <button disabled={disabled} onClick={() => setReview(false)}>Cancel</button></> :
        <button disabled={disabled} onClick={() => setReview(state.pending || book.id)}>{state.pending ? 'Resume publication' : 'Review mainnet publication'}</button>}</> :
      !proof && <small>Run the paper agents to prepare their first conversation.</small>}
    {busy && <small role="status">{busy === 'publish' ? 'Submitting the conversation and verifying consensus…' : 'Checking mainnet setup…'}</small>}
    {(error || state?.verificationError) && <><small role="alert">{error || state.verificationError}</small><button disabled={disabled} onClick={() => update('check')}>Refresh mainnet status</button></>}
  </section>;
}
