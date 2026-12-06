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

function venueFromPosition({ id, label, network, chainId, position, valueKey, holdKey, feesKey, collectedKey = null, costs = null, evidence = null }) {
  const verifiedRead = ['rpc', 'cache'].includes(position?.source) && position.simulated !== true &&
    String(network?.chainId) === chainId && /^\d+$/.test(String(position.asOf?.block));
  const funded = verifiedRead && ['live', 'cached', 'empty'].includes(position.status);
  const usable = funded && position.valuation;
  const valueRaw = usable && position.valuation[valueKey] != null ? String(position.valuation[valueKey]) : null;
  const holdRaw = usable && position.valuation[holdKey] != null ? String(position.valuation[holdKey]) : null;
  const feesRaw = usable && feesKey && position.valuation[feesKey] != null ? String(position.valuation[feesKey]) : null;
  const collectedRaw = usable && collectedKey && position.valuation[collectedKey] != null ? String(position.valuation[collectedKey]) : null;
  const differenceRaw = valueRaw != null && holdRaw != null ? String(BigInt(valueRaw) - BigInt(holdRaw)) : null;
  return {
    id, label, network, pair: position?.pair?.label ?? null,
    status: verifiedRead ? position.status : 'unavailable',
    stale: position?.stale ?? false,
    source: position?.source ?? null,
    asOf: position?.asOf ?? null,
    readAt: position?.readAt ?? null,
    quote: position?.valuation?.quote ?? null,
    inRange: funded && typeof position.position?.inRange === 'boolean' ? position.position.inRange : null,
    valueRaw, holdRaw, feesRaw, collectedRaw, differenceRaw,
    differencePct: pct(differenceRaw, holdRaw),
    valueFormatted: valueRaw == null ? null : formatRaw(valueRaw, 6),
    holdFormatted: holdRaw == null ? null : formatRaw(holdRaw, 6),
    differenceFormatted: differenceRaw == null ? null : formatRaw(differenceRaw, 6),
    costs: funded ? costs : null,
    evidence,
  };
}

export function buildFundedDesk({ robinhood = null, saucerswap = null, ethereum = null, demoPosition = null, dataSpend = null, now = Date.now } = {}) {
  const venues = [
    venueFromPosition({ id: 'robinhood', chainId: '46630', label: 'Robinhood Chain testnet', network: robinhood?.network ?? null,
      position: robinhood, valueKey: 'lpTotalRaw', holdKey: 'holdRaw', feesKey: 'lpFeesRaw',
      costs: robinhood?.costs ? { asset: 'ETH', status: robinhood.costs.status, native: robinhood.costs.native, swaps: robinhood.costs.swaps ?? null } : null,
      evidence: robinhood?.evidence ?? null }),
    venueFromPosition({ id: 'saucerswap', chainId: '296', label: 'Hedera testnet', network: saucerswap?.network ?? null,
      position: saucerswap, valueKey: 'totalReturnRaw', holdKey: 'holdRaw', feesKey: 'lpFeesRaw', collectedKey: 'collectedRaw',
      costs: saucerswap?.costs ? { asset: 'HBAR', status: saucerswap.costs.status, native: saucerswap.costs.native, swaps: saucerswap.costs.swaps ?? null } : null,
      evidence: saucerswap?.evidence ?? null }),
  ];
  const hedera = venues.find(venue => venue.id === 'saucerswap');
  if (dataSpend) {
    const samePosition = dataSpend.asOf === saucerswap?.asOf?.consensusTimestamp && dataSpend.vault === saucerswap?.vault &&
      dataSpend.nft === saucerswap?.nft && dataSpend.serial === saucerswap?.serial;
    hedera.dataSpend = samePosition || dataSpend.status === 'unavailable' ? dataSpend : null;
    hedera.afterGasAndDataRaw = samePosition && dataSpend.status === 'reconciled' && hedera.differenceRaw != null &&
      saucerswap.net?.status === 'converted' && saucerswap.net.netRaw != null && /^\d+$/.test(dataSpend.positionCostMicroUsd)
      ? String(BigInt(saucerswap.net.netRaw) - BigInt(dataSpend.positionCostMicroUsd)) : null;
  }
  const sepoliaVerified = ['rpc', 'cache'].includes(ethereum?.source) && ethereum.simulated !== true &&
    String(ethereum.network?.chainId) === '11155111' && /^\d+$/.test(String(ethereum.asOf?.block));
  const ethereumVenue = {
    id: 'ethereum', label: ethereum ? 'Uniswap v3 · Ethereum Sepolia' : 'Ethereum',
    network: ethereum?.network ?? null,
    status: !ethereum ? 'not-configured' : sepoliaVerified ? ethereum.status : 'unavailable', asOf: ethereum?.asOf ?? null,
    position: sepoliaVerified ? ethereum.position ?? null : null, amounts: sepoliaVerified ? ethereum.amounts ?? null : null,
    valuation: sepoliaVerified ? ethereum.valuation ?? null : null,
    mint: ethereum?.mint ?? null, evidence: ethereum?.evidence ?? null,
    valueRaw: null, holdRaw: null, differenceRaw: null,
    reason: ethereum?.reason ?? (ethereum ? 'The pool uses its own test USDC token. This position is reported in token units.' : 'No funded MakerMind position is configured on Ethereum.'),
  };
  venues.push(ethereumVenue);

  const configured = venues.filter((venue) => venue.id !== 'ethereum');
  const valueRaw = sum(configured.map((venue) => venue.valueRaw));
  const holdRaw = sum(configured.map((venue) => venue.holdRaw));
  const feesRaw = sum(configured.map((venue) => venue.feesRaw));
  const collectedRaw = configured.find(venue => venue.id === 'saucerswap').collectedRaw;
  const differenceRaw = valueRaw != null && holdRaw != null ? String(valueRaw - holdRaw) : null;
  const netAfterGas = differenceRaw != null && robinhood?.net?.status === 'converted' && saucerswap?.net?.status === 'converted'
    ? sum([robinhood.net.netRaw, saucerswap.net.netRaw]) : null;
  const hasSwapCoverage = configured.every(venue => venue.costs?.swaps?.status === 'no-swaps');
  const afterTrackedCosts = hasSwapCoverage && netAfterGas != null && hedera.afterGasAndDataRaw != null
    ? String(netAfterGas - BigInt(hedera.dataSpend.positionCostMicroUsd)) : null;
  const anyUnavailable = configured.some((venue) => ['unavailable', 'owner-mismatch'].includes(venue.status) || venue.valueRaw == null)
    || ['unavailable', 'owner-mismatch'].includes(ethereumVenue.status)
    || (ethereumVenue.valuation != null && ethereumVenue.valuation.status !== 'reconciled')
    || ['unavailable', 'indexing'].includes(demoPosition?.status);
  const anyCached = demoPosition?.status === 'cached' || venues.some((venue) => venue.status === 'cached' || venue.stale || venue.source === 'cache');
  const empty = venues.every(venue => ['empty', 'not-configured'].includes(venue.status) && !venue.stale && venue.source !== 'cache') &&
    (!demoPosition || demoPosition.status === 'empty');
  const status = empty ? 'empty' : anyUnavailable ? 'partial' : anyCached ? 'cached' : 'live';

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
    demoPosition,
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
      net: netAfterGas != null ? { status: 'converted', afterGasRaw: String(netAfterGas), afterTrackedCostsRaw: afterTrackedCosts,
        scope: 'Position transaction gas and swaps on both funded venues, plus position-linked HBAR payments from the registered Analyst to the signal merchant.',
        note: afterTrackedCosts == null ? 'Gas is verified. Complete swap and paid-data attribution is required for the tracked-cost result.'
          : 'All costs in the stated scope are reconciled.' } : { status: 'missing-conversion',
        note: 'Ethereum and Hedera gas are shown in ETH and HBAR. A time-aligned conversion to the stable-unit total is still required before reporting net performance.' },
    },
    notes: [
      'Only the funded Robinhood and SaucerSwap testnet reads are summed. The simulated desk-engine balances are not included.',
      'SaucerSwap value includes the settled reduction proceeds once; the later owner withdrawal is a movement of those same proceeds.',
      'The combined total uses USDC and USDG at par. Per-venue native quotes and costs remain visible.',
      'The Sepolia position is reported separately in pool token units.',
    ],
  };
}
