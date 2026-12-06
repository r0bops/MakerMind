'use client';

import { useEffect, useState } from 'react';
import { FundedEvaluation } from './desk/funded-evaluation';

export default function FundedLpSetup({ desk = false, selectedSerial, access = 'observe' }) {
  const [funding, setFunding] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState(access === 'owner-review' ? access : 'observe');
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/desk/demo/funding', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (data.status !== 'funded' || !data.funded || !data.asOf) {
          throw new Error('A funded LP could not be verified for this vault.');
        }
        if (selectedSerial && selectedSerial !== data.funded.serial) {
          throw new Error('The selected LP is no longer the current funded position. Reopen setup to choose the current LP.');
        }
        if (!controller.signal.aborted) setFunding(data);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason.message || 'The testnet position is unavailable.');
      }
    }
    load();
    return () => controller.abort();
  }, [attempt, selectedSerial]);

  const position = funding?.funded;
  const heading = desk ? 'Funded LP position' : 'Set up your funded desk';
  return <section className={desk ? 'chartcard verified-card template-position' : 'desk-entry'} aria-label={heading}>
    {desk ? <h2>{heading}</h2> : <h1>{heading}</h1>}
    <p>SaucerSwap V2 · Hedera testnet · mmrUSDC / mmrUSD</p>
    {error ? <><p role="alert">{error}</p><button type="button" onClick={() => { setError(''); setFunding(null); setAttempt(n => n + 1); }}>Retry position check</button></>
      : !position ? <p role="status">Reading the funded position from Hedera…</p> :
      <>
        <div className="entry-funded">
          <h2>Position #{position.serial}</h2>
          <p>LP inventory · {position.amounts[0]} mmrUSDC + {position.amounts[1]} mmrUSD</p>
          <p><a href={'https://hashscan.io/testnet/account/' + funding.owner}>Demo wallet</a> balance · {funding.walletBalances[0]} mmrUSDC + {funding.walletBalances[1]} mmrUSD</p>
          <p>Vault <a href={'https://hashscan.io/testnet/contract/' + funding.vault}>{funding.vault}</a> · {funding.withdrawOnly ? 'Withdraw-only' : 'Heartbeat active'} at block {funding.asOf.block}</p>
          <p>The owner signs each reduction for this vault.</p>
        </div>
        {desk ? <FundedEvaluation readOnly={choice === 'observe'} positionSerial={position.serial} /> :
          <>
            <fieldset className="template-access"><legend>How do you want to use the desk?</legend>
              <label><input type="radio" name="access" checked={choice === 'observe'} onChange={() => setChoice('observe')} /> View decisions · wallet-free</label>
              <label><input type="radio" name="access" checked={choice === 'owner-review'} onChange={() => setChoice('owner-review')} /> Review exact approvals · owner signature required</label>
            </fieldset>
            <a className="entry-primary" href={'/desk?' + new URLSearchParams({ view: 'demo-lp', serial: position.serial, access: choice })}>Open verified desk</a>
          </>}
      </>}
    <a className="entry-vault" href={desk ? '/onboard?flow=template' : '/onboard?flow=template-simulation'}>{desk ? 'Change setup' : 'Configure a simulation instead'}</a>
  </section>;
}
