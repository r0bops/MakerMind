// Desk-wide funded-position summary. The desk total is only the live, funded testnet positions
// that have a verified on-chain read. It never includes the simulated desk-engine balances, and
// it keeps each venue's native quote alongside the combined stable-unit total.
import { formatRaw } from './uniswap-math.mjs';

const sum = (values) => values.every((value) => value != null) ? values.reduce((total, value) => total + BigInt(value), 0n) : null;
const pct = (part, whole, decimals = 6) => {
  if (part == null || whole == null || BigInt(whole) === 0n) return null;
  const scaled = (BigInt(part) * 100n * 10n ** BigInt(decimals)) / BigInt(whole);
  return formatRaw(scaled, decimals, { trim: false });
};

function venueFromPosition({ id, label, network, position, valueKey, holdKey, feesKey, collectedKey = null, costs = null, evidence = null }) {
  const usable = position && !['unavailable', 'owner-mismatch'].includes(position.status) && position.valuation;
  const valueRaw = usable && position.valuation[valueKey] != null ? String(position.valuation[valueKey]) : null;
  const holdRaw = usable && position.valuation[holdKey] != null ? String(position.valuation[holdKey]) : null;
  const feesRaw = usable && feesKey && position.valuation[feesKey] != null ? String(position.valuation[feesKey]) : null;
  const collectedRaw = usable && collectedKey && position.valuation[collectedKey] != null ? String(position.valuation[collectedKey]) : null;
  const differenceRaw = valueRaw != null && holdRaw != null ? String(BigInt(valueRaw) - BigInt(holdRaw)) : null;
  return {
    id, label, network, pair: position?.pair?.label ?? null,
    status: position?.status ?? 'unavailable',
    stale: position?.stale ?? false,
    source: position?.source ?? 'rpc',
    asOf: position?.asOf ?? null,
    readAt: position?.readAt ?? null,
    quote: position?.valuation?.quote ?? null,
    valueRaw, holdRaw, feesRaw, collectedRaw, differenceRaw,
    differencePct: pct(differenceRaw, holdRaw),
    valueFormatted: valueRaw == null ? null : formatRaw(valueRaw, 6),
    holdFormatted: holdRaw == null ? null : formatRaw(holdRaw, 6),
    differenceFormatted: differenceRaw == null ? null : formatRaw(differenceRaw, 6),
    costs,
    evidence,
  };
}

export function buildFundedDesk({ robinhood = null, saucerswap = null, ethereum = null, now = Date.now } = {}) {
  const venues = [
    venueFromPosition({ id: 'robinhood', label: 'Robinhood Chain testnet', network: robinhood?.network ?? null,
      position: robinhood, valueKey: 'lpTotalRaw', holdKey: 'holdRaw', feesKey: 'lpFeesRaw',
      costs: robinhood?.costs ? { asset: 'ETH', status: robinhood.costs.status, native: robinhood.costs.native } : null,
      evidence: robinhood?.evidence ?? null }),
    venueFromPosition({ id: 'saucerswap', label: 'Hedera testnet', network: saucerswap?.network ?? null,
      position: saucerswap, valueKey: 'totalReturnRaw', holdKey: 'holdRaw', feesKey: 'lpFeesRaw', collectedKey: 'collectedRaw',
      costs: saucerswap?.costs ? { asset: 'HBAR', status: saucerswap.costs.status, native: saucerswap.costs.native } : null,
      evidence: saucerswap?.evidence ?? null }),
  ];
  const ethereumVenue = {
    id: 'ethereum', label: 'Ethereum mainnet', network: { name: 'Ethereum mainnet', chainId: '1' },
    status: ethereum?.status ?? 'not-configured', stale: false, asOf: ethereum?.asOf ?? null, readAt: ethereum?.readAt ?? null,
    quote: ethereum?.valuation?.quote ?? null, valueRaw: ethereum?.valuation?.totalReturnRaw ?? null,
    holdRaw: ethereum?.valuation?.holdRaw ?? null, feesRaw: ethereum?.valuation?.lpFeesRaw ?? null,
    collectedRaw: null, differenceRaw: null, differencePct: null, valueFormatted: null, holdFormatted: null,
    differenceFormatted: null, costs: null, evidence: ethereum?.evidence ?? null,
    reason: ethereum?.reason ?? 'No funded MakerMind position on Ethereum mainnet is configured. No value is included for this venue.',
  };
  venues.push(ethereumVenue);

  const configured = venues.filter((venue) => venue.id !== 'ethereum');
  const valueRaw = sum(configured.map((venue) => venue.valueRaw));
  const holdRaw = sum(configured.map((venue) => venue.holdRaw));
  const feesRaw = sum(configured.map((venue) => venue.feesRaw));
  const collectedRaw = sum(configured.map((venue) => venue.collectedRaw ?? '0'));
  const differenceRaw = valueRaw != null && holdRaw != null ? String(valueRaw - holdRaw) : null;
  const anyUnavailable = configured.some((venue) => ['unavailable', 'owner-mismatch'].includes(venue.status) || venue.valueRaw == null);
  const anyCached = configured.some((venue) => venue.status === 'cached' || venue.stale || venue.source === 'cache');
  const status = anyUnavailable ? 'partial' : anyCached ? 'cached' : 'live';

  return {
    schemaVersion: 1,
    status,
    source: 'live-testnet',
    simulated: false,
    readAt: new Date(Number(typeof now === 'function' ? now() : now)).toISOString(),
    reportingCurrency: 'USD stable units (USDC and USDG at par)',
    conversion: { basis: 'par', source: 'USDC and USDG are both dollar stablecoins on the funded testnets; no cross-venue market conversion is available.',
      note: 'Each venue still reports its native quote. The combined total is labelled as a par total, not a bridged or traded conversion.' },
    venues,
    total: {
      valueRaw: valueRaw?.toString() ?? null,
      holdRaw: holdRaw?.toString() ?? null,
      differenceRaw,
      differencePct: pct(differenceRaw, holdRaw),
      feesRaw: feesRaw?.toString() ?? null,
      collectedRaw: collectedRaw?.toString() ?? null,
      formatted: { value: valueRaw == null ? null : formatRaw(valueRaw, 6), hold: holdRaw == null ? null : formatRaw(holdRaw, 6),
        difference: differenceRaw == null ? null : formatRaw(differenceRaw, 6), fees: feesRaw == null ? null : formatRaw(feesRaw, 6) },
      costs: configured.map((venue) => venue.costs).filter(Boolean),
      net: { status: 'missing-conversion',
        note: 'Ethereum and Hedera gas are shown in ETH and HBAR. A time-aligned conversion to the stable-unit total is still required before reporting net performance.' },
    },
    notes: [
      'Only the funded Robinhood and SaucerSwap testnet reads are summed. The simulated desk-engine balances are not included.',
      'SaucerSwap value includes the settled reduction proceeds once; the later owner withdrawal is a movement of those same proceeds.',
      'The combined total uses USDC and USDG at par. Per-venue native quotes and costs remain visible.',
      'Ethereum has no funded MakerMind position in the checked-in evidence, so it contributes no value and is marked not configured.',
      'Gas is native ETH and HBAR. Net performance is not reported until both conversions are configured.',
    ],
  };
}
