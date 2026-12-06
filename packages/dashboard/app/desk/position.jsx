'use client';

import { Info } from '../brand';
import UniswapActionPreview, { LiquidityChangePreview } from './uniswap-action-preview';

// The funded Robinhood position is deliberately separate from the asset selector. It is a
// testnet position with its own NFT, pool and network, never an NVDA or ETH balance.
const STATUS = {
  live: { label: 'LIVE', tone: 'good' },
  empty: { label: 'NO LIQUIDITY', tone: '' },
  cached: { label: 'CACHED', tone: 'warn' },
  indexing: { label: 'INDEXING', tone: 'warn' },
  partial: { label: 'PARTIAL', tone: 'warn' },
  'not-configured': { label: 'NO POSITION', tone: '' },
  unavailable: { label: 'UNAVAILABLE', tone: 'bad' },
  'owner-mismatch': { label: 'OWNER MISMATCH', tone: 'bad' },
};

const RANGE = {
  in: { label: 'In range · eligible to earn trading fees', tone: 'good' },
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

function displayHolding(raw, decimals) {
  if (raw == null) return '—';
  const exact = decimal(raw, decimals);
  const shown = Number(exact).toLocaleString('en-US', { maximumSignificantDigits: 5, useGrouping: false });
  return shown === exact ? exact : `≈${shown}`;
}

const usdg = (raw) => `${decimal(raw, 6, { minimum: 6, maximum: 6 })} USDG`;
const tsla = (raw) => `${decimal(raw, 18, { minimum: 12, maximum: 18 })} TSLA`;
const stamp = (value) => value ? `${new Date(value).toISOString().slice(0, 19).replace('T', ' ')} UTC` : '—';
const price = (value) => value == null ? '—' : Number(value).toLocaleString('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const pct = (value) => value == null ? '—' : `${Number(value).toFixed(Math.abs(Number(value)) < 0.01 ? 6 : 4)}%`;

function Badge({ position, testId = 'funded-status' }) {
  const status = STATUS[position.status] ?? STATUS.unavailable;
  const cached = position.status === 'cached' || position.stale || position.source === 'cache';
  return <em className={`position-badge ${cached ? 'warn' : status.tone}`} data-testid={testId}>{cached ? 'CACHED' : status.label}</em>;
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

// Each venue uses its own test tokens. The bars indicate funded custody,
// while the labels retain the units and precision of the on-chain read.
export function verifiedHoldings(snapshot, error) {
  const desk = snapshot?.chain?.fundedDesk;
  const demo = desk?.demoPosition;
  const robinhood = snapshot?.position;
  const sepolia = desk?.venues?.find(venue => venue.id === 'ethereum');
  const vault = snapshot?.vaultState;
  const usable = read => ['live', 'cached', 'empty'].includes(read?.status);
  const card = (read, amounts, detail) => {
    const values = usable(read) ? amounts.filter(amount => amount.value != null) : [];
    const missing = snapshot || error ? (STATUS[read?.status]?.label ?? 'Unavailable') : 'Reading…';
    const cached = read?.stale || read?.source === 'cache' || read?.status === 'cached';
    return {
      balances: values.length ? values.map(({ value, symbol }) => `${value} ${symbol}`) : [usable(read) && read.status !== 'empty' ? 'Balance unavailable' : missing],
      hasFunds: values.some(amount => Number(amount.value) > 0),
      range: [cached && 'Cached', detail].filter(Boolean).join(' · '),
    };
  };
  const demoPositions = demo?.positions ?? [];
  const demoAmounts = demoPositions.flatMap(position => position.amounts.map((value, i) => ({
    value, symbol: ['mmrUSDC', 'mmrUSD'][i] + (demoPositions.length > 1 ? ` · #${position.serial}` : ''),
  })));
  const idle = vault?.live ? (vault.assets ?? []).map(asset => ({
    value: asset.balance == null ? null : decimal(asset.balance, asset.decimals), symbol: asset.symbol,
  })) : [];
  return {
    saucerswap: card(demo, demoAmounts, ['Hedera', ...demoPositions.map(p => `#${p.serial}`)].join(' · ')),
    robinhood: card(robinhood, [{ value: robinhood?.valuation?.formatted?.lpTotal, symbol: 'USDG' }], 'USDG / TSLA'),
    uniswap: card(sepolia, (sepolia?.amounts ?? []).map(a => ({ value: a.formatted, symbol: a.label })), 'Ethereum Sepolia'),
    vault: card(vault?.live ? { status: 'live' } : null, idle, 'Idle tokens · Hedera'),
  };
}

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
      <figcaption><b>Uniswap v4 · USDG / TSLA</b><Info>The funded testnet position, independent of the asset selector.</Info>
        <em className={`position-badge ${error ? 'bad' : ''}`}>{error ? 'UNAVAILABLE' : 'READING'}</em></figcaption>
      {error ? <div className="position-alert" data-testid="funded-source-unavailable"><b>The verified snapshot is unavailable.</b>
        <p>{error}</p><p>No amounts, fees, block or P&amp;L are asserted. This is not a zero position.</p></div>
        : <p className="position-wait">Reading NFT 1103185 from Robinhood Chain testnet…</p>}
    </figure>;
  }

  const range = RANGE[position.position?.rangeStatus] ?? { label: 'Range unknown', tone: '' };
  const unavailable = position.status === 'unavailable' || !position.asOf;
  const empty = position.status === 'empty';
  const hasFeeAmounts = ['zero', 'live'].includes(position.fees?.status) && position.fees.usdg?.raw != null && position.fees.tsla?.raw != null;
  const gross = position.valuation?.differenceRaw;
  const costs = position.costs;
  const net = position.net;
  const wallet = position.custody?.ownerWallet;

  return <figure className="chartcard positioncard" data-testid="funded-position">
    <figcaption>
      <b>Uniswap v4 · USDG / TSLA</b>
      <Badge position={position} />
    </figcaption>

    <div className="position-meta">
      <span>{position.network?.name ?? 'Robinhood Chain testnet'}</span>
      <span>NFT <b>#{position.tokenId}</b></span>
      {position.asOf && <span>Block <b data-testid="funded-block">{position.asOf.block}</b> · {stamp(position.asOf.timestamp)}</span>}
      {position.owner?.matches === false && <span className="bad">Owner mismatch</span>}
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
      <div className="lp-overview">
        <div className="lp-balance">
          <h3>Value in the pool</h3>
          <strong data-testid="funded-principal">{position.valuation?.lpPrincipalRaw == null ? 'Unavailable' : usdg(position.valuation.lpPrincipalRaw)}</strong>
          <p>{displayHolding(position.amounts?.usdg?.raw, 6)} USDG + {displayHolding(position.amounts?.tsla?.raw, 18)} TSLA</p>
          <p className={range.tone}>{range.label}</p>
        </div>
        <div className="lp-fees">
          <h3>Uncollected trading fees</h3>
          <strong data-testid="funded-fees">{!hasFeeAmounts ? 'Amount unavailable' : position.fees.status === 'zero' ? 'No fees to collect'
            : `${decimal(position.fees.usdg.raw, 6)} USDG + ${decimal(position.fees.tsla.raw, 18)} TSLA`}</strong>
          <p>{position.owner?.matches === true ? 'Preview what the owner could collect. No wallet needed.' : 'A preview requires verified ownership.'}</p>
          {position.owner?.matches === true && <UniswapActionPreview />}
        </div>
      </div>

      {position.owner?.matches === true && <details className="lp-details">
        <summary>Preview adding or removing liquidity</summary>
        <p>Check a 10% change to this position with a 0.5% price tolerance. This preview moves no funds.</p>
        <LiquidityChangePreview />
      </details>}

      <details className="lp-details">
        <summary>Performance and pool details</summary>
        <div className="position-grid">
          <div><span>Value if held instead</span><b data-testid="funded-hold">{position.valuation?.holdRaw == null ? '—' : usdg(position.valuation.holdRaw)}</b>
            <small data-testid="funded-hold-basis">Opening deposit · {usdg(position.opening?.amounts?.usdg?.raw)} + {tsla(position.opening?.amounts?.tsla?.raw)}</small></div>
          <div><span>Difference before gas</span><b className={gross == null ? '' : BigInt(gross) < 0n ? 'loss' : 'gain'} data-testid="funded-difference">{gross == null ? '—' : usdg(gross)}</b>
            <small>{gross == null ? 'Comparison unavailable' : pct(position.valuation?.differencePct)}</small></div>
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
      </details>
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

const usdc = (raw) => `${decimal(raw, 6, { minimum: 6, maximum: 6 })} USDC`;
const tstock = (raw) => `${decimal(raw, 6, { minimum: 6, maximum: 6 })} tSTOCK`;
const hbar = (raw) => `${decimal(raw, 8, { minimum: 8, maximum: 8 })} HBAR`;
const stable = (raw) => `${decimal(raw, 6, { minimum: 6, maximum: 6 })} USD stable`;

function DeskBadge({ status }) {
  const item = STATUS[status] ?? STATUS.unavailable;
  const tone = status === 'cached' ? 'warn' : item.tone;
  return <em className={`position-badge ${tone}`}>{status === 'not-configured' ? 'NO POSITION' : item.label}</em>;
}

export function fundedDeskSummary(desk) {
  if (!desk) return { text: 'Funded desk · reading live positions', tone: '' };
  if (desk.status === 'partial') return { text: 'Funded desk · partial read', tone: 'bad' };
  const value = desk.total?.formatted?.value;
  const difference = desk.total?.formatted?.difference;
  if (value == null) return { text: 'Funded desk · no total', tone: '' };
  return { text: `Funded desk · ${stable(desk.total.valueRaw)} · ${difference == null ? 'no total P&L' : `${stable(desk.total.differenceRaw)} vs hold`}`,
    tone: difference == null ? '' : BigInt(desk.total.differenceRaw) < 0n ? 'bad' : 'good' };
}

function SaucerswapRawAccounting({ position }) {
  const fees = position.fees?.accounting;
  return <details className="position-raw">
    <summary>Raw accounting, flows and rounding</summary>
    <dl>
      <div><dt>Opening mint</dt><dd>{position.opening?.txId} · block {position.opening?.block}</dd></div>
      <div><dt>Reduction</dt><dd>{position.flows?.reduction?.txId} · block {position.flows?.reduction?.block}</dd></div>
      <div><dt>Withdrawal</dt><dd>{position.flows?.withdrawal?.txId} · block {position.flows?.withdrawal?.block}</dd></div>
      <div><dt>Fee growth inside 0 / 1</dt><dd>{fees?.feeGrowthInside0X128 ?? '—'} / {fees?.feeGrowthInside1X128 ?? '—'}</dd></div>
      <div><dt>Fee growth at last update 0 / 1</dt><dd>{fees?.feeGrowthInside0LastX128 ?? '—'} / {fees?.feeGrowthInside1LastX128 ?? '—'}</dd></div>
      <div><dt>Tokens owed 0 / 1</dt><dd>{fees?.tokensOwed0 ?? '—'} / {fees?.tokensOwed1 ?? '—'}</dd></div>
      <div><dt>Mint-equivalent current amounts</dt><dd>{position.amounts?.mintEquivalent ? `${position.amounts.mintEquivalent.quote} USDC raw / ${position.amounts.mintEquivalent.base} tSTOCK raw` : '—'}</dd></div>
    </dl>
  </details>;
}

export function SaucerswapPosition({ position }) {
  if (!position) {
    return <figure className="chartcard positioncard" data-testid="saucerswap-position">
      <figcaption><b>USDC / tSTOCK · SaucerSwap V2 · Hedera testnet</b><Info>The funded SaucerSwap position, independent of the asset selector.</Info><em className="position-badge">READING</em></figcaption>
      <p className="position-wait">Reading NFT serial 493 from Hedera testnet…</p>
    </figure>;
  }

  const range = RANGE[position.position?.rangeStatus] ?? { label: 'Range unknown', tone: '' };
  const unavailable = position.status === 'unavailable' || !position.asOf;
  const empty = position.status === 'empty';
  const feesUnavailable = position.fees?.status === 'unavailable';
  const gross = position.valuation?.differenceRaw;
  const costs = position.costs;
  const net = position.net;
  const idle = position.custody?.managedIdle;
  const reduction = position.flows?.reduction?.collected;

  return <figure className="chartcard positioncard" data-testid="saucerswap-position">
    <figcaption>
      <b>USDC / tSTOCK · SaucerSwap V2 · Hedera testnet</b>
      <Info>NFT serial 493 in vault 0.0.11721019. The report separates the current LP, the settled reduction proceeds and the owner withdrawal.</Info>
      <Badge position={position} testId="saucerswap-status" />
    </figcaption>

    <div className="position-meta">
      <span>Network <b>{position.network?.name ?? 'Hedera testnet'}</b> · {position.network?.chainId ?? '296'}</span>
      <span>NFT <b>serial {position.serial}</b></span>
      <span>Vault <b>{position.vault}</b></span>
      <span>As of block <b data-testid={position.asOf ? 'saucerswap-block' : undefined}>{position.asOf?.block ?? '—'}</b></span>
      <span>{position.asOf ? stamp(position.asOf.timestamp) : 'timestamp unavailable'}</span>
      <span>Owner <b>{position.owner?.matches === true ? 'verified' : position.owner?.matches === false ? 'mismatch' : 'not read'}</b></span>
      <span className={range.tone}>{range.label}</span>
    </div>

    {position.source === 'cache' || position.stale ? <p className="position-cache" data-testid="saucerswap-cache">
      Cached snapshot · originally read {stamp(position.readAt)} at block {position.asOf?.block ?? '—'}.
      {position.error ? ` Last refresh failed: ${position.error}` : ''}
    </p> : null}

    {unavailable ? <div className="position-alert" data-testid="saucerswap-unavailable">
      <b>The SaucerSwap read is unavailable.</b>
      <p>{position.error ?? 'The RPC or Mirror Node did not return a complete snapshot.'}</p>
      <p>No amounts, fees or P&amp;L are shown. This is not a zero balance and it is not a fresh observation.</p>
    </div> : null}

    {empty ? <div className="position-alert">
      <b>The position exists and has zero liquidity.</b>
      <p>The contract read proves zero amounts and zero uncollected fees. No P&amp;L is asserted because a withdrawal would be an external flow.</p>
    </div> : null}

    {!unavailable && !empty && <>
      <div className="position-grid">
        <div><span>Current LP principal</span><b data-testid="saucerswap-principal">{position.valuation?.lpPrincipalRaw == null ? '—' : usdc(position.valuation.lpPrincipalRaw)}</b>
          <small>{usdc(position.amounts?.quote?.raw)} + {tstock(position.amounts?.base?.raw)}</small></div>
        <div><span>Collected proceeds</span><b data-testid="saucerswap-collected">{position.valuation?.collectedRaw == null ? '—' : usdc(position.valuation.collectedRaw)}</b>
          <small>{reduction ? `${usdc(reduction.quote.raw)} + ${tstock(reduction.base.raw)} at the reduction` : 'Reduction proceeds unavailable.'}</small></div>
        <div><span>Uncollected fees</span><b data-testid="saucerswap-fees">{feesUnavailable ? 'Unavailable'
          : position.fees.status === 'zero' ? '0.000000 USDC + 0.000000 tSTOCK' : `${usdc(position.fees.quote.raw)} + ${tstock(position.fees.base.raw)}`}</b>
          <small>{feesUnavailable ? 'Fee growth read failed; not shown as zero.'
            : position.fees.status === 'zero' ? 'Zero proved by fee growth and tokens owed.' : 'Accrued but not collected.'}</small></div>
        <div><span>Total return</span><b data-testid="saucerswap-total">{position.valuation?.totalReturnRaw == null ? '—' : usdc(position.valuation.totalReturnRaw)}</b>
          <small>LP principal + collected proceeds + fees, each once.</small></div>
        <div><span>Hold benchmark</span><b data-testid="saucerswap-hold">{position.valuation?.holdRaw == null ? '—' : usdc(position.valuation.holdRaw)}</b>
          <small>Actual mint: {usdc(position.opening?.amounts?.quote?.raw)} + {tstock(position.opening?.amounts?.base?.raw)}</small></div>
        <div><span>Difference vs hold</span><b className={gross == null ? '' : BigInt(gross) < 0n ? 'loss' : 'gain'} data-testid="saucerswap-difference">{position.valuation?.differenceRaw == null ? '—' : usdc(position.valuation.differenceRaw)}</b>
          <small>{position.valuation?.differencePct == null ? 'Fees unavailable, so no total P&L.' : `${pct(position.valuation.differencePct)} · gross of gas`}</small></div>
      </div>

      <dl className="position-amounts">
        <div><dt>USDC · token0 · 6 decimals</dt><dd><span data-testid="saucerswap-amount-usdc">{position.amounts?.quote?.raw ?? '—'} raw</span><small>{usdc(position.amounts?.quote?.raw)}</small></dd></div>
        <div><dt>tSTOCK · token1 · 6 decimals</dt><dd><span data-testid="saucerswap-amount-tstock">{position.amounts?.base?.raw ?? '—'} raw</span><small>{tstock(position.amounts?.base?.raw)}</small></dd></div>
        <div><dt>Pool price</dt><dd><span>1 tSTOCK = {price(position.pair?.price?.usdcPerTstock)} USDC</span><small>1 USDC = {price(position.pair?.price?.tstockPerUsdc)} tSTOCK</small></dd></div>
        <div><dt>Ticks and liquidity</dt><dd><span>{position.position?.tickLower} → {position.position?.tickUpper}</span><small>{position.position?.liquidity} liquidity units · last change {position.flows?.reduction?.remainingLiquidity}</small></dd></div>
      </dl>

      <div className="position-costs" data-testid="saucerswap-costs">
        {costs?.native ? <p><b>Gas:</b> {hbar(costs.native.tinybar)} ({costs.native.tinybar} tinybar) across {costs.transactions.length} receipts.
          {net?.status === 'converted' ? ` Net after gas: ${usdc(net.netRaw)} at ${net.conversion?.source ?? 'the configured conversion'}.`
            : ' No time-aligned HBAR→USDC conversion is configured, so the difference above is gross of gas.'}</p>
          : <p><b>Gas:</b> receipts unavailable. The difference above is gross of costs.</p>}
        <p className="position-note">{idle?.note} {idle?.quote ? `Vault idle ${usdc(idle.quote.raw)} + ${tstock(idle.base.raw)}.` : ''}
          The collected reduction proceeds were withdrawn to the owner and are counted once as return proceeds.</p>
      </div>

      <SaucerswapRawAccounting position={position} />
    </>}

    <div className="position-links">
      <a href={position.evidence?.mint} target="_blank" rel="noreferrer">Mint receipt ↗</a>
      <a href={position.evidence?.reduction} target="_blank" rel="noreferrer">Reduction ↗</a>
      <a href={position.evidence?.withdrawal} target="_blank" rel="noreferrer">Withdrawal ↗</a>
      <a href={position.evidence?.hcs} target="_blank" rel="noreferrer">Hedera audit message ↗</a>
      <a href={position.evidence?.vault} target="_blank" rel="noreferrer">Vault ↗</a>
      <a href={position.evidence?.nft} target="_blank" rel="noreferrer">Position NFT ↗</a>
    </div>
  </figure>;
}

function VenueRow({ venue, onOpenUniswap }) {
  if (venue.network?.chainId === '11155111') {
    const valuation = venue.valuation;
    const poolUnits = raw => `${decimal(raw, 6, { minimum: 6, maximum: 6 })} ${valuation.quote}`;
    return <div className="desk-venue" data-testid="desk-venue-ethereum">
      <div className="desk-venue-head"><b>{venue.label}</b><DeskBadge status={venue.status} /></div>
      <div className="desk-venue-body">
        {venue.position && <span>Position <b>#{venue.position.tokenId} · {venue.position.feeTier} fee</b></span>}
        {venue.amounts?.map((amount) => <span key={amount.address}>{amount.label} <b>{amount.formatted}</b></span>)}
        {typeof venue.position?.inRange === 'boolean' && <span>Range <b>{venue.position.inRange ? 'In range' : 'Out of range'}</b></span>}
        {valuation?.valueRaw != null && <span>Position value <b>{poolUnits(valuation.valueRaw)}</b></span>}
        {valuation?.lifetimeFeesRaw != null && <span>Lifetime fees <b>{poolUnits(valuation.lifetimeFeesRaw)}</b></span>}
        {valuation?.afterPositionGasRaw != null && <span>Difference vs hold after position gas <b>{poolUnits(valuation.afterPositionGasRaw)}</b></span>}
        {venue.asOf && <span>Block <b>{venue.asOf.block}</b></span>}
        {venue.mint && <span>Mint <b>{venue.mint.finalized ? 'Finalized' : 'Awaiting finality'}</b></span>}
      </div>
      {venue.reason && <p className="position-note">{venue.reason}</p>}
      <div className="position-links">
        <a href={venue.evidence?.mint} target="_blank" rel="noreferrer">Sepolia mint ↗</a>
        <a href={venue.evidence?.pool} target="_blank" rel="noreferrer">Uniswap pool ↗</a>
      </div>
    </div>;
  }
  const costs = venue.costs;
  return <div className="desk-venue" data-testid={`desk-venue-${venue.id}`}>
    <div className="desk-venue-head"><b>{venue.label}</b><DeskBadge status={venue.status} /></div>
    <div className="desk-venue-body">
      <span>Value <b>{venue.valueRaw == null ? '—' : `${decimal(venue.valueRaw, 6, { minimum: 6, maximum: 6 })} ${venue.quote ?? 'USD'}`}</b></span>
      <span>Hold <b>{venue.holdRaw == null ? '—' : `${decimal(venue.holdRaw, 6, { minimum: 6, maximum: 6 })} ${venue.quote ?? 'USD'}`}</b></span>
      <span>Difference <b className={venue.differenceRaw == null ? '' : BigInt(venue.differenceRaw) < 0n ? 'loss' : 'gain'}>{venue.differenceRaw == null ? '—' : `${decimal(venue.differenceRaw, 6, { minimum: 6, maximum: 6 })} ${venue.quote ?? 'USD'}`}</b></span>
      {venue.inRange != null && <span>Range <b>{venue.inRange ? 'In range' : 'Out of range'}</b></span>}
      {venue.feesRaw != null && <span>Uncollected fees <b>{decimal(venue.feesRaw, 6, { minimum: 6 })} {venue.quote}</b></span>}
      {venue.collectedRaw != null ? <span>Collected <b>{`${decimal(venue.collectedRaw, 6, { minimum: 6, maximum: 6 })} ${venue.quote ?? 'USD'}`}</b></span> : null}
      <span>As of <b>{venue.asOf?.block ?? '—'}</b></span>
      {costs?.native ? <span>Gas <b>{costs.asset === 'HBAR' ? hbar(costs.native.tinybar) : `${costs.native.eth} ETH`}</b></span> : null}
    </div>
    {venue.id === 'robinhood' && <button type="button" className="lp-open" onClick={onOpenUniswap}>View Uniswap position and fees →</button>}
    {venue.reason ? <p className="position-note">{venue.reason}</p> : null}
  </div>;
}

function DemoVaultPosition({ snapshot }) {
  const { status, positions, asOf } = snapshot;
  return <div className="desk-venue" data-testid="desk-demo-vault">
    <div className="desk-venue-head"><b>SaucerSwap demo vault · {snapshot.pair}</b><DeskBadge status={status} /></div>
    {positions.map((position) => <div key={position.serial}>
      <div className="desk-venue-body">
        <span>Position <b>#{position.serial}</b></span>
        <span>mmrUSDC <b>{position.amounts[0]}</b></span>
        <span>mmrUSD <b>{position.amounts[1]}</b></span>
        <span>Range <b>{position.inRange ? 'In range' : 'Out of range'}</b></span>
      </div>
      {position.transaction && <div className="position-links">
        <a href={`https://hashscan.io/testnet/transaction/${position.transaction}`} target="_blank" rel="noreferrer">Vault mint receipt ↗</a>
      </div>}
    </div>)}
    {status === 'empty' && <p className="position-note">Ready for the next demo mint.</p>}
    {status === 'indexing' && <p className="position-note">Waiting for Mirror Node to confirm NFT custody.</p>}
    {status === 'unavailable' && <p className="position-note">The demo vault could not be read.</p>}
    {asOf && <div className="desk-venue-body"><span>Hedera block <b>{asOf.block}</b></span></div>}
    <div className="position-links">
      <a href={`https://hashscan.io/testnet/contract/${snapshot.vault}`} target="_blank" rel="noreferrer">Owner vault ↗</a>
      {status === 'empty' && <a href="/demo/funding">Review funding</a>}
    </div>
  </div>;
}

export function FundedDesk({ desk, onOpenUniswap }) {
  const walkthrough = <div className="position-links"><a href="/demo">Testnet walkthrough</a></div>;
  if (!desk) {
    return <figure className="chartcard positioncard" data-testid="funded-desk">
      <figcaption><b>Funded desk · live testnet only</b><Info>The desk total is built from the funded on-chain positions, separate from the simulation.</Info><em className="position-badge">READING</em></figcaption>
      <p className="position-wait">Reading the funded testnet positions…</p>
      {walkthrough}
    </figure>;
  }
  const total = desk.total;
  const difference = total?.differenceRaw;
  const fundedCount = desk.venues.filter(({ status }) => status === 'live' || status === 'cached').length;
  return <figure className="chartcard positioncard" data-testid="funded-desk">
    <figcaption>
      <b>Funded desk · live testnet only</b>
      <Info>The combined total uses the Robinhood and reported SaucerSwap stable units at par. Sepolia and the Hedera demo vault show their balances in native pool token units.</Info>
      <DeskBadge status={desk.status} />
    </figcaption>
    {walkthrough}

    <div className="position-meta">
      <span>Status <b data-testid="funded-desk-status">{desk.status}</b></span>
      <span>Source <b>live testnet reads</b></span>
      <span>Simulated balances <b>excluded</b></span>
      <span>Venues <b>{fundedCount} funded</b></span>
    </div>

    {desk.status === 'empty' && <p className="position-note">No active LP positions at the verified blocks. <a href="/desk?mode=depeg">Explore the simulated depeg replay</a></p>}
    <div className="position-grid desk-total-grid">
      <div><span>Combined value</span><b data-testid="funded-desk-value">{total?.valueRaw == null ? '—' : stable(total.valueRaw)}</b><small>Robinhood and SaucerSwap · principal + proceeds + fees</small></div>
      <div><span>Hold benchmark</span><b data-testid="funded-desk-hold">{total?.holdRaw == null ? '—' : stable(total.holdRaw)}</b><small>Same opening baskets held</small></div>
      <div><span>Difference vs hold</span><b className={difference == null ? '' : BigInt(difference) < 0n ? 'loss' : 'gain'} data-testid="funded-desk-difference">{total?.differenceRaw == null ? '—' : stable(total.differenceRaw)}</b><small>{total?.differencePct == null ? '—' : `${pct(total.differencePct)} · gross of gas`}</small></div>
      <div><span>Uncollected fees</span><b data-testid="funded-desk-fees">{total?.feesRaw == null ? '—' : stable(total.feesRaw)}</b><small>Each venue's fee read adds once</small></div>
    </div>

    <div className="desk-venues">
      {desk.venues.map((venue) => <VenueRow key={venue.id} venue={venue} onOpenUniswap={onOpenUniswap} />)}
      {desk.demoPosition && <DemoVaultPosition snapshot={desk.demoPosition} />}
    </div>

    <div className="position-costs" data-testid="funded-desk-costs">
      <p><b>Costs (native):</b> {desk.total?.costs?.map((cost) => cost.native ? (cost.asset === 'HBAR' ? hbar(cost.native.tinybar) : `${cost.native.eth} ETH`) : `${cost.asset} unavailable`).join(' · ') || 'unavailable'}.</p>
      {total?.net?.afterTrackedCostsRaw != null
        ? <p><b>Difference vs hold after gas, swaps and paid data</b> <span data-testid="funded-desk-after-costs">{stable(total.net.afterTrackedCostsRaw)}</span></p>
        : total?.net?.afterGasRaw != null && <p><b>Difference vs hold after gas</b> <span data-testid="funded-desk-after-gas">{stable(total.net.afterGasRaw)}</span></p>}
      <p className="position-note">{total?.net?.afterTrackedCostsRaw != null ? total.net.scope : total?.net?.note}</p>
      <p className="position-note">{desk.conversion?.note} {desk.conversion?.source}</p>
    </div>

    <details className="position-raw">
      <summary>Desk accounting notes</summary>
      <ul>{desk.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
    </details>

    <div className="position-links">
      <a href={desk.venues.find((venue) => venue.id === 'robinhood')?.evidence?.transaction} target="_blank" rel="noreferrer">Robinhood mint ↗</a>
      <a href={desk.venues.find((venue) => venue.id === 'saucerswap')?.evidence?.mint} target="_blank" rel="noreferrer">SaucerSwap mint ↗</a>
      <a href={desk.venues.find((venue) => venue.id === 'saucerswap')?.evidence?.reduction} target="_blank" rel="noreferrer">SaucerSwap reduction ↗</a>
    </div>
  </figure>;
}
