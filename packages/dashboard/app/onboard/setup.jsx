'use client';

import { useEffect, useRef, useState } from 'react';
import { GUARDRAILS, VENUES } from '../../lib/desk-engine';
import { EXAMPLE_RULES, applyChange, applyRule, changedFields, describeRules, findConflicts, fitShares, saveSetup } from '../../lib/intent';
import { Info, Logo, PoweredByHedera, fonts } from '../brand';
import { CAPITAL_TOKEN, FAUCET_LIMITS, faucetClaimMessage } from '../../../decision/desk-capital.mjs';

const VENUE_COLOR = { saucerswap: '#7CFF6B', robinhood: '#CCFF00', uniswap: '#FF4FA3' };
const ASSETS = [
  { id: 'nvda', pair: 'mNVDA / mUSD', name: 'NVDA stock token', note: 'Live price from Robinhood Chain', ready: true },
  { id: 'eth', pair: 'WETH / USDC', name: 'Ether', note: 'Deep pools on all three venues', ready: true },
  { id: 'tsla', pair: 'TSLA / USDG', name: 'TSLA stock token', note: 'Coming soon' },
  { id: 'usdc', pair: 'USDC / USDT', name: 'Stablecoin pair', note: 'Coming soon' },
];
const GOALS = [
  { id: 'conservative', title: 'Protect capital first', text: 'Small steps, tight limits, less in any one place.' },
  { id: 'balanced', title: 'Steady fee income', text: 'Room to act, with limits on size and concentration.' },
  { id: 'active', title: 'Maximise fees', text: 'Widest limits. The desk can move everything at once.' },
];
const AGENTS = [
  { name: 'Analyst', color: '#5aa9ff', role: 'Reads the market. Proposes actions.', field: 'analyst', kind: 'account' },
  { name: 'Quant', color: '#b08cff', role: 'Prices each action against holding.', id: null,
    why: 'The Quant is fixed code, not an AI model, so it has no account and signs nothing. Its identity is the fingerprint of its code: the same code and the same inputs always give the same scores, so anyone can re-run and check them.' },
  { name: 'Risk Officer', color: '#ffb454', role: 'Enforces your rules. Can veto.', field: 'risk', kind: 'account' },
  { name: 'Executor', color: '#4ade80', role: 'Moves funds, within your limits.', field: 'executor', kind: 'account' },
  { name: 'Message record', color: '#f5f5f5', role: 'Public log of every decision.', field: 'topic', kind: 'topic' },
];
// Each limit, why it exists, and what moving it does.
const LIMITS = [
  { key: 'band', label: 'Share held in the asset', unit: '%',
    why: 'How much of your money may sit in the asset rather than in dollars. When the mix drifts outside this band the desk hedges it back. A narrower band means less exposure to its price, but more hedging trades and their cost.' },
  { key: 'maxVenueShare', label: 'Most on one venue', unit: '%', min: 20, max: 100, step: 5,
    why: 'Caps how much of your liquidity can sit on a single venue, so one venue failing or one chain stalling cannot affect everything. Lower is safer; higher lets the desk follow trading volume more freely.' },
  { key: 'maxActionShare', label: 'Most moved in one action', unit: '%', min: 10, max: 100, step: 5,
    why: 'Caps how much the desk can move in a single step, so one wrong decision cannot move the whole position. Lower is safer; higher lets the desk get out faster when it needs to.' },
  { key: 'dataBudget', label: 'Data budget', unit: 'HBAR', min: 0, max: 2, step: 0.05, raw: true,
    why: 'The most the Analyst may spend buying forecasts. A reading costs 0.005 HBAR, so 0.25 HBAR buys 50 readings. When it runs out the desk falls back to its own free estimate.' },
];
// The wallet and position code is loaded only when the Wallet step needs it, so the first steps stay light.
const walletTools = () => Promise.all([import('../../lib/judge-wallet'), import('../../lib/desk-position')]).then(([wallets, positions]) => ({ ...wallets, ...positions }));
const positionLink = (serial) => `https://hashscan.io/testnet/token/${CAPITAL_TOKEN.pool.positionNft}/${serial}`;
const uniswapPositionLink = (id) => `https://app.uniswap.org/positions/v3/ethereum_sepolia/${id}`;
const robinhoodPositionLink = (id) => `${CAPITAL_TOKEN.robinhood.explorer}/token/${CAPITAL_TOKEN.robinhood.positionManager}/instance/${id}`;
const STEPS = ['Name', 'Capital', 'Asset', 'Venues', 'Goal', 'Rules', 'Agents', 'Review', 'Wallet'];
const money = (value) => Math.round(value).toLocaleString('en-US');
const toSlider = (value) => Math.log10(value / 1000) / 3 * 100;
const fromSlider = (position) => { const raw = 1000 * 10 ** (position / 100 * 3); const unit = raw < 10_000 ? 500 : raw < 100_000 ? 5_000 : 50_000; return Math.round(raw / unit) * unit; };

// A number field that lets you type freely and applies the value, clamped, when you finish.
function Num({ value, min, max, step, label, onCommit }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const commit = () => { const number = Number(text); if (text === '' || Number.isNaN(number)) { setText(String(value)); return; }
    const next = Math.min(max, Math.max(min, number)); onCommit(next); setText(String(next)); };
  return <input type="number" inputMode="decimal" min={min} max={max} step={step} value={text} aria-label={label} onChange={(event) => setText(event.target.value)}
    onBlur={commit} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} />;
}

const SOURCE = 'https://github.com/r0bops/MakerMind/blob/main/packages/decision/quant-scoring.mjs';

export default function DeskSetup({ quantHash = null, registrations, initialScope }) {
  const [scope, setScope] = useState(initialScope);
  const team = registrations?.find(row => row.owner + '/' + row.vault === scope);
  const [step, setStep] = useState(initialScope ? STEPS.indexOf('Agents') : 0);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [funding, setFunding] = useState(false);
  const [fundError, setFundError] = useState('');
  const [wallet, setWallet] = useState(null);
  const walletId = useRef(null);
  const owner = useRef(null);
  const [progress, setProgress] = useState('');
  const [positions, setPositions] = useState({});
  const [positionErrors, setPositionErrors] = useState({});
  const [opening, setOpening] = useState('');
  const [capital, setCapital] = useState(10_000);
  const [asset, setAsset] = useState('nvda');
  const [picked, setPicked] = useState(VENUES.map(({ id }) => id));
  // /onboard?venues=choose starts with no venue selected, so each one is picked by hand.
  useEffect(() => { if (new URLSearchParams(window.location.search).get('venues') === 'choose') setPicked([]); }, []);
  const [goal, setGoal] = useState('balanced');
  const [guardrail, setGuardrail] = useState({ ...GUARDRAILS.balanced });
  const [approval, setApproval] = useState({ mode: 'auto', ask: [] });
  const [rules, setRules] = useState([]);
  const [draft, setDraft] = useState('');
  const [missed, setMissed] = useState('');
  const [reading, setReading] = useState(false);
  const [understood, setUnderstood] = useState({});
  const [setBy, setSetBy] = useState({});
  const [pending, setPending] = useState(null);

  const all = picked.length === VENUES.length;
  const shares = fitShares(Object.fromEntries(VENUES.filter(({ id }) => picked.includes(id)).map((venue) => [venue.id, all ? venue.share : 1 / picked.length])), guardrail);
  const clearRules = () => { setRules([]); setUnderstood({}); setSetBy({}); setMissed(''); setPending(null); };
  const chooseGoal = (id) => { setGoal(id); setGuardrail({ ...GUARDRAILS[id] }); clearRules(); };
  const accept = (text, result, replaced = []) => {
    const fields = changedFields({ guardrail, approval }, result);
    setMissed(''); setPending(null); setGuardrail(result.guardrail); setApproval(result.approval); setDraft('');
    setRules((current) => [...current.filter((rule) => rule !== text && !replaced.includes(rule)), text]);
    setUnderstood((current) => ({ ...current, [text]: result.reply }));
    setSetBy((current) => ({ ...current, ...Object.fromEntries(fields.map((field) => [field, text])) }));
  };
  // A rule is checked before it is applied: the limits must still hold together, and a rule that undoes an earlier one needs a yes.
  const consider = (text, result, flagged = [], why = '') => {
    const problems = findConflicts(result.guardrail, picked);
    if (problems.length) return setMissed(problems.join(' '));
    const fields = changedFields({ guardrail, approval }, result);
    const replaced = [...new Set([...fields.map((field) => setBy[field]), ...flagged])].filter((rule) => rule && rule !== text && rules.includes(rule));
    if (replaced.length) return setPending({ text, result, replaced, why });
    accept(text, result);
  };
  // The model reads the sentence. The built-in reader covers the example buttons and steps in if the model cannot be reached.
  const addRule = async (text, { instant = false } = {}) => {
    setMissed(''); setPending(null);
    if (instant) { const direct = applyRule(text, guardrail, approval); return direct ? consider(text, direct) : setMissed('I did not understand that one.'); }
    setReading(true);
    try {
      const response = await fetch('/api/desk/intent', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, guardrail, approval, rules, venues: picked }), signal: AbortSignal.timeout(45_000) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      const result = applyChange(body.change, guardrail, approval);
      if (result) consider(text, result, body.change.conflictsWith ?? [], body.change.conflictReason ?? '');
      else setMissed(body.change?.note || 'That does not change any of the limits above. Try one of the examples below.');
    } catch {
      const direct = applyRule(text, guardrail, approval);
      if (direct) consider(text, direct); else setMissed('I did not understand that one. Try one of the examples below.');
    } finally { setReading(false); }
  };
  const setLimit = (key, value) => setGuardrail((current) => ({ ...current, label: 'Custom', [key]: value }));
  const toggleVenue = (id) => setPicked((current) => current.includes(id) ? (current.length > 1 ? current.filter((item) => item !== id) : current) : [...current, id]);
  const teamLink = team && '/desk/live?' + new URLSearchParams({ owner: team.owner, vault: team.vault, asset });
  const deskName = name.trim() || 'My desk';
  // The desk signs on-chain actions with this wallet. The key is kept for this browser tab only, and it is a testnet key.
  const launch = () => { try { if (owner.current) window.sessionStorage.setItem('makermind.session.key', owner.current.privateKey); } catch { /* the desk will ask for the password */ }
    saveSetup({ name: deskName, capital, asset, shares, goal, guardrail, approval, rules, wallet: wallet ? { ...wallet, position: positions.saucerswap ?? null, uniswap: positions.uniswap ?? null, robinhoodPosition: positions.robinhood ?? null } : null, source: 'simulation' }); window.location.href = `/desk/live?asset=${asset}`; };
  const at = STEPS[step];
  // The wallet is made in this browser and encrypted with the password. The faucet mints the chosen capital to it.
  // Half of the SaucerSwap share arrives as the asset, so the wallet can open a balanced position there without swapping.
  const assetValue = asset === 'nvda' && shares.saucerswap ? Math.floor(capital * shares.saucerswap / 2) : 0;
  // The Uniswap share is delivered on Ethereum Sepolia, half of it as the asset, and opened there from the same wallet.
  const sepoliaValue = asset === 'nvda' && shares.uniswap ? Math.floor(capital * shares.uniswap) : 0;
  // The Robinhood Chain share is delivered there the same way and opened as a Uniswap v4 position.
  const robinhoodValue = asset === 'nvda' && shares.robinhood ? Math.floor(capital * shares.robinhood) : 0;
  const LEGS = {
    saucerswap: { ready: (grant) => !!grant.asset, open: async (grant) => (await walletTools()).openSaucerPosition(owner.current, { dollars: grant.asset.value, asset: grant.asset.amount }, setProgress) },
    robinhood: { ready: (grant) => !!grant.robinhood?.asset, open: async (grant) => (await walletTools()).openRobinhoodPosition(owner.current, { dollars: grant.robinhood.dollars, asset: grant.robinhood.asset.amount }, setProgress) },
    uniswap: { ready: (grant) => !!grant.sepolia?.asset, open: async (grant) => (await walletTools()).openUniswapPosition(owner.current, { dollars: grant.sepolia.dollars, asset: grant.sepolia.asset.amount }, setProgress) },
  };
  const openPosition = async (venue, grant) => {
    setPositionErrors((current) => ({ ...current, [venue]: '' })); setFunding(true); setOpening(venue);
    try { const opened = await LEGS[venue].open(grant); setPositions((current) => ({ ...current, [venue]: opened })); }
    catch (error) { setPositionErrors((current) => ({ ...current, [venue]: error.shortMessage || error.message || 'The position did not open.' })); }
    finally { setFunding(false); setOpening(''); setProgress(''); }
  };
  const createWallet = async (event) => {
    event.preventDefault(); setFunding(true); setFundError(''); setProgress('Creating your wallet');
    let grant = null;
    try {
      if (!window.isSecureContext || !navigator.locks) throw new Error('Open this page using HTTPS or localhost to create a wallet.');
      walletId.current ??= crypto.randomUUID();
      owner.current = await (await walletTools()).unlockAccount(walletId.current, password);
      localStorage.setItem('makermind.judge.last', walletId.current);
      const amount = Math.min(FAUCET_LIMITS.max, Math.max(FAUCET_LIMITS.min, Math.round(capital)));
      const onSepolia = Math.min(sepoliaValue, Math.floor(amount / 2));
      const onRobinhood = Math.min(robinhoodValue, Math.floor(amount / 2), amount - onSepolia);
      const part = Math.min(assetValue, Math.floor((amount - onSepolia - onRobinhood) / 2));
      setProgress('Funding it from the MakerMind faucet');
      const signature = await owner.current.signMessage(faucetClaimMessage(owner.current.address, amount, part, onSepolia, onRobinhood));
      const response = await fetch('/api/desk/faucet', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: owner.current.address, amount, assetValue: part, sepoliaValue: onSepolia, robinhoodValue: onRobinhood, signature }), signal: AbortSignal.timeout(180_000) });
      grant = await response.json();
      if (!response.ok) throw new Error(grant.error);
      setWallet(grant); setPassword('');
    } catch (error) { grant = null; setFundError(error.code === 'INVALID_ARGUMENT' ? 'Could not unlock the wallet. Check your password.' : error.message || 'Funding did not complete. Try again.'); }
    finally { setFunding(false); setProgress(''); }
    for (const venue of Object.keys(LEGS)) if (grant && LEGS[venue].ready(grant)) await openPosition(venue, grant);
  };

  return <main className={`onboard ${fonts}`}>
    <header><Logo size={22} /><PoweredByHedera /></header>
    <div className="frame">
      <ol className="steps">{STEPS.map((name, index) => <li key={name} className={index === step ? 'on' : index < step ? 'done' : ''}>
        <button type="button" onClick={() => setStep(index)}><i>{index + 1}</i>{name}</button></li>)}</ol>

      <section className="panel">
        {at === 'Name' && <>
          <h1>Name your desk <Info>A label for your desk. It is shown on your desk and in your review, and you can use any name you like.</Info></h1>
          <form className="rule" onSubmit={(event) => { event.preventDefault(); setStep(step + 1); }}>
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={40} placeholder="My desk" aria-label="Desk name" autoFocus />
          </form>
        </>}
        {at === 'Capital' && <>
          <h1>How much capital? <Info>Test dollars on Hedera testnet. In the last step your wallet is funded with exactly this amount of {CAPITAL_TOKEN.symbol} from the MakerMind faucet.</Info></h1>
          <p className="figure">{money(capital)} <small>mUSD</small></p>
          <input className="range" type="range" min="0" max="100" step="0.5" value={toSlider(capital)} onChange={(event) => setCapital(fromSlider(Number(event.target.value)))} aria-label="Capital" />
          <div className="picks">{[5_000, 10_000, 50_000, 100_000, 500_000].map((value) => <button type="button" key={value} className={capital === value ? 'on' : ''} onClick={() => setCapital(value)}>{money(value)}</button>)}</div>
        </>}
        {at === 'Asset' && <>
          <h1>Which asset? <Info>The pair the desk provides liquidity for. One side is the asset, the other is a dollar token.</Info></h1>
          <div className="cards">{ASSETS.map((item) => <button type="button" key={item.id} disabled={!item.ready} className={asset === item.id ? 'on' : ''} onClick={() => setAsset(item.id)}>
            <b>{item.pair}</b><span>{item.name}</span><small>{item.note}</small></button>)}</div>
        </>}
        {at === 'Venues' && <>
          <h1>Which venues? <Info>The desk spreads your liquidity across these and moves it towards the one with the most trading. Pick at least one.</Info></h1>
          <div className="cards three">{VENUES.map((venue) => <button type="button" key={venue.id} className={picked.includes(venue.id) ? 'on' : ''} onClick={() => toggleVenue(venue.id)} style={{ '--venue': VENUE_COLOR[venue.id] }}>
            <img src={venue.logo} alt="" /><b>{venue.name}</b><span>{venue.chain}</span><small>{picked.includes(venue.id) ? `${money(capital * shares[venue.id])} mUSD to start` : 'Not used'}</small></button>)}</div>
        </>}
        {at === 'Goal' && <>
          <h1>What matters most? <Info>This sets your starting limits. You can change any of them in the next step.</Info></h1>
          <div className="cards three">{GOALS.map((item) => <button type="button" key={item.id} className={goal === item.id ? 'on' : ''} onClick={() => chooseGoal(item.id)}>
            <b>{item.title}</b><span>{item.text}</span></button>)}</div>
        </>}
        {at === 'Rules' && <>
          <h1>Your rules <Info>The Risk Officer checks every action against these limits and blocks anything outside them. Set them directly, or type a rule and the desk will fill it in.</Info></h1>
          <div className="limits-edit">
            <p><span>{guardrail.label === 'Custom' ? 'Your limits' : <>Defaults for <b>{GOALS.find(({ id }) => id === goal).title.toLowerCase()}</b>. Edit any value.</>}</span>
              {guardrail.label === 'Custom' && <button type="button" onClick={() => chooseGoal(goal)}>Reset to defaults</button>}</p>
            {LIMITS.map((limit) => <div key={limit.key}>
              <label>{limit.label} <Info>{limit.why}</Info></label>
              {limit.key === 'band' ? <span className="pair">
                <Num label="Lowest share" min={0} max={Math.round(guardrail.baseBand[1] * 100) - 5} step={5} value={Math.round(guardrail.baseBand[0] * 100)} onCommit={(next) => setLimit('baseBand', [next / 100, guardrail.baseBand[1]])} />
                <i>to</i>
                <Num label="Highest share" min={Math.round(guardrail.baseBand[0] * 100) + 5} max={100} step={5} value={Math.round(guardrail.baseBand[1] * 100)} onCommit={(next) => setLimit('baseBand', [guardrail.baseBand[0], next / 100])} />
                <em>%</em></span>
                : <span className="pair"><Num label={limit.label} min={limit.min} max={limit.max} step={limit.step} value={limit.raw ? guardrail[limit.key] : Math.round(guardrail[limit.key] * 100)}
                  onCommit={(next) => setLimit(limit.key, limit.raw ? next : next / 100)} /><em>{limit.unit}</em></span>}
            </div>)}
          </div>
          <p className="or">Or say it in your own words</p>
          <form className="rule" onSubmit={(event) => { event.preventDefault(); if (draft.trim() && !reading) addRule(draft.trim()); }}>
            <input value={draft} onChange={(event) => { setDraft(event.target.value); setMissed(''); }} maxLength={300} placeholder="For example: never move more than a quarter at once" aria-label="Type a rule" />
            <button type="submit" disabled={reading}>{reading ? 'Reading…' : 'Add rule'}</button>
          </form>
          {rules.length > 0 && <ul className="added" aria-live="polite">{rules.map((rule) => <li key={rule}>{rule}{understood[rule] && <small>{understood[rule]}</small>}</li>)}</ul>}
          {missed && <p className="missed" role="alert">{missed}</p>}
          {pending && <div className="conflict" role="alertdialog" aria-label="This rule changes an earlier one">
            <p><b>This changes an earlier rule.</b> {pending.why || 'They set the same limit to different values.'}</p>
            <ul>{pending.replaced.map((rule) => <li key={rule}><s>{rule}</s></li>)}<li>{pending.text}<small>{pending.result.reply}</small></li></ul>
            <div><button type="button" className="primary" onClick={() => accept(pending.text, pending.result, pending.replaced)}>Replace the earlier rule</button>
              <button type="button" onClick={() => setPending(null)}>Keep the earlier rule</button></div>
          </div>}
          <div className="picks wrap">{EXAMPLE_RULES.map((rule) => <button type="button" key={rule} className={rules.includes(rule) ? 'on' : ''} onClick={() => addRule(rule, { instant: true })}>{rule}</button>)}</div>
          <div className="approve"><span>Approvals</span>{[['auto', 'Automatic inside the rules'], ['selected', 'Ask for some actions'], ['manual', 'Ask every time']].map(([id, text]) =>
            <button type="button" key={id} className={approval.mode === id ? 'on' : ''} onClick={() => addRule(id === 'selected' ? 'Ask me before hedges' : id === 'auto' ? 'auto-approve' : 'ask me every time', { instant: true })}>{text}</button>)}</div>
        </>}
        {at === 'Agents' && <>
          <h1>Your agents <Info>The public registration identifies the Analyst, Risk Officer and message topic for a Hedera testnet owner and vault.</Info></h1>
          {registrations?.length > 0 && <label>Registered desk <select value={team ? scope : ''} onChange={event => setScope(event.target.value)}>
            <option value="">New desk</option>{registrations.map(row => <option key={row.owner + '/' + row.vault} value={row.owner + '/' + row.vault}>Owner {row.owner} · Vault {row.vault}</option>)}
          </select></label>}
          <p role="status">{registrations === null ? 'Agent registry unavailable.' : team ? 'Registered on Hedera testnet.' : 'Agent setup pending.'}</p>
          <ul className="agents">{AGENTS.map(agent => <li key={agent.name} style={{ '--tone': agent.color }}><i />
            <div><b>{agent.name}</b><span>{agent.role}</span></div>
            {agent.field ? (team?.[agent.field] ? <a href={`https://hashscan.io/testnet/${agent.kind}/${team[agent.field]}`} target="_blank" rel="noreferrer">{team[agent.field]} ↗</a> : <em>{team && agent.field === 'executor' ? 'See vault configuration' : 'Pending'}</em>)
              : <em>{quantHash ? <a href={SOURCE} target="_blank" rel="noreferrer" title={`sha256 ${quantHash}`}>code {quantHash.slice(0, 10)}… ↗</a> : 'Fixed code'} <Info side="left">{agent.why}</Info></em>}</li>)}</ul>
          {teamLink && <a href={teamLink}>Open registered desk (read-only) →</a>}
        </>}
        {at === 'Review' && <>
          <h1>Review your desk</h1>
          <dl className="review">
            <div><dt>Desk</dt><dd>{deskName}</dd></div>
            <div><dt>Capital</dt><dd>{money(capital)} mUSD</dd></div>
            <div><dt>Asset</dt><dd>{ASSETS.find(({ id }) => id === asset).pair}</dd></div>
            <div><dt>Venues</dt><dd>{VENUES.filter(({ id }) => picked.includes(id)).map(({ name }) => name).join(', ')}</dd></div>
            <div><dt>Goal</dt><dd>{guardrail.label === 'Custom' ? `${GOALS.find(({ id }) => id === goal).title}, with your changes` : GOALS.find(({ id }) => id === goal).title}</dd></div>
            <div><dt>Rules</dt><dd>{describeRules(guardrail, approval).map((line) => <span key={line}>{line}</span>)}</dd></div>
          </dl>
        </>}
        {at === 'Wallet' && <>
          <h1>Create and fund your wallet <Info>The wallet is created in this browser and its key is encrypted with your password. Nothing is sent to MakerMind except the public address. These are testnet funds with no real value.</Info></h1>
          {wallet ? <dl className="review">
            <div><dt>Wallet</dt><dd><a href={`https://hashscan.io/testnet/account/${wallet.address}`} target="_blank" rel="noreferrer">{wallet.address} ↗</a></dd></div>
            <div><dt>Funded with</dt><dd>{wallet.asset ? `${money(wallet.dollars)} ${wallet.symbol} and ${wallet.asset.amount.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${wallet.asset.symbol} on Hedera` : `${money(wallet.amount)} ${wallet.symbol}`}{wallet.hbar ? `, plus ${wallet.hbar} test HBAR for fees` : ''}{wallet.already ? ' (already funded)' : ''}</dd></div>
            <div><dt>On Hedera</dt><dd>{wallet.transfer ? <a href={wallet.transfer} target="_blank" rel="noreferrer">Funding transaction ↗</a> : null}
              <a href={`https://hashscan.io/testnet/token/${CAPITAL_TOKEN.token}`} target="_blank" rel="noreferrer">{CAPITAL_TOKEN.symbol} token {CAPITAL_TOKEN.token} ↗</a></dd></div>
            {wallet.sepolia && <div><dt>On Ethereum Sepolia</dt><dd>{wallet.sepolia.error ? <span className="missed">{wallet.sepolia.error}</span>
              : wallet.sepolia.asset ? <>{money(wallet.sepolia.dollars)} {wallet.symbol} and {wallet.sepolia.asset.amount.toLocaleString('en-US', { maximumFractionDigits: 2 })} {wallet.sepolia.asset.symbol}
                <a href={wallet.sepolia.transaction} target="_blank" rel="noreferrer">Funding transaction ↗</a></> : 'Already funded'}</dd></div>}
            {wallet.robinhood && <div><dt>On Robinhood Chain</dt><dd>{wallet.robinhood.error ? <span className="missed">{wallet.robinhood.error}</span>
              : wallet.robinhood.asset ? <>{money(wallet.robinhood.dollars)} {wallet.symbol} and {wallet.robinhood.asset.amount.toLocaleString('en-US', { maximumFractionDigits: 2 })} {wallet.robinhood.asset.symbol}
                <a href={wallet.robinhood.transaction} target="_blank" rel="noreferrer">Funding transaction ↗</a></> : 'Already funded'}</dd></div>}
            {[['saucerswap', 'SaucerSwap position', 'Hedera'], ['robinhood', 'Uniswap v4 position', 'Robinhood Chain'], ['uniswap', 'Uniswap v3 position', 'Ethereum Sepolia']].filter(([venue]) => LEGS[venue].ready(wallet)).map(([venue, label, chain]) => {
              const position = positions[venue];
              const link = !position ? null : venue === 'saucerswap' ? (position.serial != null ? [positionLink(position.serial), `Position #${position.serial}`] : null)
                : position.id ? [(venue === 'robinhood' ? robinhoodPositionLink : uniswapPositionLink)(position.id), `Position #${position.id}`] : null;
              return <div key={venue}><dt>{label}<small>{chain}</small></dt><dd>{position
                ? <>{link ? <a href={link[0]} target="_blank" rel="noreferrer">{link[1]} ↗</a> : 'Position opened'}
                  <span>{money(position.dollars)} {wallet.symbol} and {position.asset.toLocaleString('en-US', { maximumFractionDigits: 2 })} {CAPITAL_TOKEN.asset.symbol}, in a ±3% range</span>
                  <a href={position.transaction} target="_blank" rel="noreferrer">Mint transaction ↗</a></>
                : positionErrors[venue] ? <><span className="missed">{positionErrors[venue]}</span><button type="button" className="link" disabled={funding} onClick={() => openPosition(venue, wallet)}>Try again</button></>
                  : <span role="status">{opening === venue ? `${progress || 'Working'}…` : 'Waiting…'}</span>}</dd></div>;
            })}
          </dl> : <>
            <p className="or">The MakerMind faucet will send <b>{money(capital)} {CAPITAL_TOKEN.symbol}</b> and {FAUCET_LIMITS.hbar} test HBAR to a new Hedera testnet wallet.</p>
            <form className="rule" onSubmit={createWallet}>
              <input type="password" value={password} onChange={(event) => { setPassword(event.target.value); setFundError(''); }} minLength={10} required autoComplete="new-password" placeholder="Choose a wallet password (10 or more characters)" aria-label="Wallet password" />
              <button type="submit" disabled={funding || password.length < 10}>{funding ? `${progress || 'Working'}…` : 'Create and fund'}</button>
            </form>
            {fundError && <p className="missed" role="alert">{fundError} <button type="button" className="link" onClick={launch}>Launch without a wallet</button></p>}
          </>}
        </>}
        <footer>
          {step > 0 && <button type="button" className="ghost" onClick={() => setStep(step - 1)}>Back</button>}
          {at === 'Review' && teamLink ? <a className="primary" href={teamLink}>Open registered desk (read-only) →</a> : at === 'Wallet' ? <button type="button" className="primary" disabled={!wallet || funding} onClick={launch}>Launch your desk</button>
            : <button type="button" className="primary" disabled={(at === 'Name' && !name.trim()) || (at === 'Venues' && !picked.length)} onClick={() => setStep(step + 1)}>Continue</button>}
        </footer>
      </section>

      {step >= STEPS.indexOf('Rules') && <aside className="summary" aria-label="Your desk so far">
        <h2>{deskName}</h2>
        <p className="total">{money(capital)} <small>{asset === 'eth' ? 'USDC' : 'mUSD'} · {ASSETS.find(({ id }) => id === asset).pair}</small></p>
        <div className="split">{VENUES.map((venue) => { const share = shares[venue.id] ?? 0;
          return <div key={venue.id} className={share ? '' : 'off'} style={{ '--venue': VENUE_COLOR[venue.id] }}>
            <span><img src={venue.logo} alt="" />{venue.name}</span><div className="bar"><i style={{ width: `${share * 100}%` }} /></div><b>{share ? money(capital * share) : '—'}</b></div>; })}</div>
        <ul className="limits">{describeRules(guardrail, approval).map((line) => <li key={line}>{line}</li>)}</ul>
      </aside>}
    </div>
  </main>;
}
