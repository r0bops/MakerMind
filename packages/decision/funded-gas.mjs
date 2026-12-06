import rates from './fixtures/funded-gas-prices.json' with { type: 'json' };

// Every native fee must match its own historical observation, including zero fees.
export function historicalGasCost(asset, costs) {
  const records = rates[asset];
  if (!records || costs?.status !== 'complete' || costs.transactions?.length !== records.length) return null;
  const observed = new Map(costs.transactions.map(tx => [tx.hash, tx]));
  let microUsd = 0n;
  let native = 0n;
  for (const record of records) {
    const raw = observed.get(record.hash)?.[asset === 'ETH' ? 'feeWei' : 'tinybar'];
    if (raw == null || String(raw) !== record.nativeRaw) return null;
    const denominator = BigInt(record.nativeDenominator);
    microUsd += (BigInt(raw) * BigInt(record.microUsdNumerator) + denominator / 2n) / denominator;
    native += BigInt(raw);
  }
  if (String(native) !== costs.native?.[asset === 'ETH' ? 'wei' : 'tinybar']) return null;
  return { microUsd, conversion: { source: asset === 'ETH' ? 'Coinbase ETH-USD completed minute closes' : 'Hedera consensus exchange rates',
    receipts: records.map(({ hash, source, at }) => ({ hash, source, at })) } };
}
