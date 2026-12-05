'use client';

import { useState } from 'react';

export function LiquidityChangePreview() {
  const [action, setAction] = useState('decrease');
  return <>
    <label>Change to preview <select value={action} onChange={event => setAction(event.target.value)}>
      <option value="decrease">Remove 10%</option>
      <option value="increase">Add 10%</option>
    </select></label>
    <UniswapActionPreview key={action} action={action} />
  </>;
}

export default function UniswapActionPreview({ action = 'collect' }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    setError('');
    setResult(null);
    try {
      const response = await fetch('/api/desk/demo/uniswap' + (action === 'collect' ? '' : '?action=' + action), { cache: 'no-store' });
      if (!response.ok) throw new Error('Collection preview unavailable');
      setResult(await response.json());
    } catch {
      setError('Unable to verify this preview on Robinhood testnet. Try again in a moment.');
    } finally {
      setChecking(false);
    }
  }

  return <div className="fee-check">
    <button type="button" disabled={checking} onClick={check}>{checking ? 'Checking the position…' : action === 'collect' ? 'Check collectible fees' : 'Check liquidity change'}</button>
    <div role="status" aria-live="polite">{result && <>
      {action === 'collect' ? <><strong>{result.fees ? `${result.fees.usdg} USDG and ${result.fees.tsla} TSLA collectible` : 'Fee amounts unavailable'}</strong>
      <p>Collection simulated · no funds moved.</p></> : <>
        <strong>{action === 'increase' ? 'Maximum deposit' : 'Minimum withdrawal'} · {result.limits.usdg} USDG + {result.limits.tsla} TSLA</strong>
        <p>{result.simulated ? 'The contract accepted this change in simulation.' : 'Simulation is blocked.'}</p>
        {result.blockers.includes('INSUFFICIENT_TOKEN_BALANCE') && <p>The owner needs more test tokens for this deposit.</p>}
        {result.blockers.includes('PERMIT2_APPROVALS_PENDING') && <p>The owner needs to approve token spending for this deposit.</p>}
      </>}
      <a href={`https://explorer.testnet.chain.robinhood.com/block/${result.block}`} target="_blank" rel="noreferrer">Block {result.block} ↗</a>
      {' · '}<time dateTime={result.at}>{new Date(result.at).toISOString().slice(0, 19).replace('T', ' ')} UTC</time>
    </>}</div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
