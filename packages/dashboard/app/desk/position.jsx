'use client';

import { Info } from '../brand';

// The funded Robinhood position is deliberately separate from the asset selector. It is a
// testnet position with its own NFT, pool and network, never an NVDA or ETH balance.
const STATUS = {
  live: { label: 'LIVE', tone: 'good' },
  empty: { label: 'NO LIQUIDITY', tone: '' },
  cached: { label: 'CACHED', tone: 'warn' },
  unavailable: { label: 'UNAVAILABLE', tone: 'bad' },
  'owner-mismatch': { label: 'OWNER MISMATCH', tone: 'bad' },
};

const RANGE = {
  in: { label: 'In range · earning fees', tone: 'good' },
  below: { label: 'Below range · all USDG', tone: 'bad' },
  above: { label: 'Above range · all TSLA', tone: 'bad' },
  'lower-bound': { label: 'At lower bound', tone: 'warn' },
  'upper-bound': { label: 'At upper bound', tone: 'warn' },
};

function decimal(raw, decimals, { minimum = 0, maximum = decimals } = {}) {
  if (raw == null) return '—';
  const value = BigInt(raw);
  const negative = value < 0n;
  const digits = Number(decimals);
  const text = (negative ? -value : value).toString().padStart(digits + 1, '0');
  const whole = digits === 0 ? text : text.slice(0, -digits);
  let fraction = digits === 0 ? '' : text.slice(-digits);
  if (fraction.length > maximum) fraction = fraction.slice(0, maximum);
  fraction = fraction.replace(/0+$/, '');
  if (fraction.length < minimum) fraction = fraction.padEnd(minimum, '0');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

const usdg = (raw) => `${decimal(raw, 6, { minimum: 6, maximum: 6 })} USDG`;
const tsla = (raw) => `${decimal(raw, 18, { minimum: 12, maximum: 18 })} TSLA`;
const stamp = (value) => value ? `${new Date(value).toISOString().slice(0, 19).replace('T', ' ')} UTC` : '—';
const price = (value) => value == null ? '—' : Number(value).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const pct = (value) => value == null ? '—' : `${Number(value).toFixed(4)}%`;

function Badge({ position }) {
  const status = STATUS[position.status] ?? STATUS.unavailable;
  const cached = position.status === 'cached' || position.stale || position.source === 'cache';
  return <em className={`position-badge ${cached ? 'warn' : status.tone}`} data-testid="funded-status">{cached ? 'CACHED' : status.label}</em>;
}

function Summary({ position }) {
  if (!position) return { text: 'Funded USDG/TSLA · reading position', tone: '' };
  if (position.status === 'unavailable') return { text: 'Funded USDG/TSLA · read unavailable', tone: 'bad' };
  if (position.status === 'empty') return { text: 'Funded USDG/TSLA · no liquidity', tone: '' };
  const total = position.valuation?.lpTotalRaw;
  const difference = position.valuation?.differenceRaw;
  return { text: `Funded USDG/TSLA · ${total == null ? 'fees unavailable' : usdg(total)} · ${difference == null ? 'no total P&L' : `${usdg(difference)} vs hold`}`,
    tone: difference == null ? '' : BigInt(difference) < 0n ? 'bad' : 'good' };
}

export function fundedSummary(position) { return Summary({ position }); }

function RawAccounting({ position }) {
  const fees = position.fees?.accounting;
  return <details className="position-raw">
    <summary>Raw accounting and rounding</summary>
    <dl>
      <div><dt>Position key</dt><dd>{position.position?.positionKey ?? fees?.positionKey ?? '—'}</dd></div>
      <div><dt>NFT salt</dt><dd>{position.position?.salt ?? fees?.salt ?? '—'}</dd></div>
      <div><dt>Pool sqrt price</dt><dd>{position.pool?.sqrtPriceX96 ?? '—'} (Q96)</dd></div>
      <div><dt>Fee growth inside 0 / 1</dt><dd>{fees?.feeGrowthInside0X128 ?? '—'} / {fees?.feeGrowthInside1X128 ?? '—'}</dd></div>
      <div><dt>Fee growth at last update 0 / 1</dt><dd>{fees?.feeGrowthInside0LastX128 ?? '—'} / {fees?.feeGrowthInside1LastX128 ?? '—'}</dd></div>
      <div><dt>Withdrawable (rounded down)</dt><dd>{position.amounts?.withdrawable ? `${position.amounts.withdrawable.usdg} USDG base units / ${position.amounts.withdrawable.tsla} TSLA base units` : '—'}</dd></div>
    </dl>
  </details>;
}

export function FundedPosition({ position, error = null }) {
  if (!position) {
    return <figure className="chartcard positioncard" data-testid="funded-position">
      <figcaption><b>USDG / TSLA · Robinhood Chain testnet</b><Info>The funded testnet position, independent of the asset selector.</Info>
        <em className={`position-badge ${error ? 'bad' : ''}`}>{error ? 'UNAVAILABLE' : 'READING'}</em></figcaption>
      {error ? <div className="position-alert" data-testid="funded-source-unavailable"><b>The verified snapshot is unavailable.</b>
        <p>{error}</p><p>No amounts, fees, block or P&amp;L are asserted. This is not a zero position.</p></div>
        : <p className="position-wait">Reading NFT 1103185 from Robinhood Chain testnet…</p>}
    </figure>;
  }

  const range = RANGE[position.position?.rangeStatus] ?? { label: 'Range unknown', tone: '' };
  const unavailable = position.status === 'unavailable' || !position.asOf;
  const empty = position.status === 'empty';
  const feesUnavailable = position.fees?.status === 'unavailable';
  const gross = position.valuation?.differenceRaw;
  const costs = position.costs;
  const net = position.net;
  const wallet = position.custody?.ownerWallet;

  return <figure className="chartcard positioncard" data-testid="funded-position">
    <figcaption>
      <b>USDG / TSLA · Robinhood Chain testnet</b>
      <Info>NFT 1103185 in the Uniswap v4 USDG/TSLA pool. This report is read-only and always separate from the selected asset.</Info>
      <Badge position={position} />
    </figcaption>

    <div className="position-meta">
      <span>Network <b>{position.network?.name ?? 'Robinhood Chain testnet'}</b> · {position.network?.chainId ?? '46630'}</span>
      <span>NFT <b>#{position.tokenId}</b></span>
      <span>As of block <b data-testid={position.asOf ? 'funded-block' : undefined}>{position.asOf?.block ?? '—'}</b></span>
      <span>{position.asOf ? stamp(position.asOf.timestamp) : 'timestamp unavailable'}</span>
      <span>Owner <b>{position.owner?.matches === true ? 'verified' : position.owner?.matches === false ? 'mismatch' : 'not read'}</b></span>
      <span className={range.tone}>{range.label}</span>
    </div>

    {position.source === 'cache' || position.stale ? <p className="position-cache" data-testid="position-cache">
      Cached snapshot · originally read {stamp(position.readAt)} at block {position.asOf?.block ?? '—'}.
      {position.error ? ` Last refresh failed: ${position.error}` : ''}
    </p> : null}

    {unavailable ? <div className="position-alert" data-testid="position-unavailable">
      <b>The position read is unavailable.</b>
      <p>{position.error ?? 'The RPC did not return a complete snapshot.'}</p>
      <p>No amounts, fees or P&amp;L are shown. This is not a zero balance and it is not a fresh observation.</p>
    </div> : null}

    {empty ? <div className="position-alert">
      <b>The position exists and has zero liquidity.</b>
      <p>The contract read proves zero amounts and zero uncollected fees. No P&amp;L is asserted because a withdrawal would be an external flow.</p>
    </div> : null}

    {!unavailable && !empty && <>
      <div className="position-grid">
        <div><span>LP principal</span><b data-testid="funded-principal">{position.valuation?.lpPrincipalRaw == null ? '—' : usdg(position.valuation.lpPrincipalRaw)}</b>
          <small>{usdg(position.amounts?.usdg?.raw)} + {tsla(position.amounts?.tsla?.raw)}</small></div>
        <div><span>Uncollected fees</span><b data-testid="funded-fees">{feesUnavailable ? 'Unavailable'
          : position.fees.status === 'zero' ? '0.000000 USDG + 0 TSLA' : `${usdg(position.fees.usdg.raw)} + ${tsla(position.fees.tsla.raw)}`}</b>
          <small>{feesUnavailable ? 'Fee growth read failed; not shown as zero.'
            : position.fees.status === 'zero' ? 'Zero proved by the pool fee-growth state.' : 'Accrued but not collected.'}</small></div>
        <div><span>Hold benchmark</span><b data-testid="funded-hold">{position.valuation?.holdRaw == null ? '—' : usdg(position.valuation.holdRaw)}</b>
          <small data-testid="funded-hold-basis">Actual mint: {usdg(position.opening?.amounts?.usdg?.raw)} + {tsla(position.opening?.amounts?.tsla?.raw)}</small></div>
        <div><span>Difference vs hold</span><b className={gross == null ? '' : BigInt(gross) < 0n ? 'loss' : 'gain'} data-testid="funded-difference">{position.valuation?.differenceRaw == null ? '—' : usdg(position.valuation.differenceRaw)}</b>
          <small>{position.valuation?.differencePct == null ? 'Fees unavailable, so no total P&L.' : `${pct(position.valuation.differencePct)} · gross of gas`}</small></div>
      </div>

      <dl className="position-amounts">
        <div><dt>USDG · token0 · 6 decimals</dt><dd><span data-testid="funded-amount-usdg">{position.amounts?.usdg?.raw ?? '—'} raw</span><small>{usdg(position.amounts?.usdg?.raw)}</small></dd></div>
        <div><dt>TSLA · token1 · 18 decimals</dt><dd><span data-testid="funded-amount-tsla">{position.amounts?.tsla?.raw ?? '—'} raw</span><small>{tsla(position.amounts?.tsla?.raw)}</small></dd></div>
        <div><dt>Pool price</dt><dd><span>1 TSLA = {price(position.pair?.price?.usdgPerTsla)} USDG</span><small>1 USDG = {price(position.pair?.price?.tslaPerUsdg)} TSLA</small></dd></div>
        <div><dt>Ticks and liquidity</dt><dd><span>{position.position?.tickLower} → {position.position?.tickUpper}</span><small>{position.position?.liquidity} liquidity units · pool {position.pool?.liquidity}</small></dd></div>
      </dl>

      <div className="position-costs" data-testid="funded-costs">
        {costs?.native ? <p><b>Gas:</b> {costs.native.eth} ETH ({costs.native.wei} wei) across {costs.transactions.length} receipts.
          {net?.status === 'converted' ? ` Net after gas: ${usdg(net.netRaw)} at ${net.conversion?.source ?? 'the configured conversion'}.`
            : ' No time-aligned ETH→USDG conversion is configured, so the difference above is gross of gas.'}</p>
          : <p><b>Gas:</b> receipts unavailable. The difference above is gross of costs.</p>}
        <p className="position-note">{position.custody?.managedIdle?.note} {wallet ? `Owner wallet ${usdg(wallet.usdg.raw)} and ${tsla(wallet.tsla.raw)} is context only.` : ''}</p>
      </div>

      <RawAccounting position={position} />
    </>}

    <div className="position-links">
      <a href={position.evidence?.transaction} target="_blank" rel="noreferrer">Mint receipt ↗</a>
      <a href={position.evidence?.hcs} target="_blank" rel="noreferrer">Hedera audit message ↗</a>
      {position.asOf?.block ? <a href={`https://explorer.testnet.chain.robinhood.com/block/${position.asOf.block}`} target="_blank" rel="noreferrer">Snapshot block ↗</a> : null}
      <a href={position.evidence?.block} target="_blank" rel="noreferrer">Opening block ↗</a>
      <a href={position.evidence?.nft} target="_blank" rel="noreferrer">Position NFT ↗</a>
    </div>
  </figure>;
}
