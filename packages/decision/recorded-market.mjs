import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

function readRows(root, folder, file) {
  const [header, ...lines] = readFileSync(join(root, folder, file), 'utf8').trim().split(/\r?\n/);
  const columns = header.split(',');
  return lines.map((line) => {
    const values = line.split(',');
    if (values.length !== columns.length) throw new Error(`Unexpected CSV row in ${file}`);
    return Object.fromEntries(columns.map((column, index) => [column, values[index]]));
  });
}

function number(value, label) {
  const result = Number(value);
  if (!value || !Number.isFinite(result) || result < 0) throw new Error(`Invalid ${label}`);
  return result;
}

function chronological(rows) {
  if (rows.length === 0 || rows.some(({ at }, index) => !Number.isFinite(at) || (index > 0 && at <= rows[index - 1].at))) {
    throw new Error('Expected a nonempty, strictly ordered market series');
  }
  return rows;
}

function candles(root, folder, file) {
  return chronological(readRows(root, folder, file).map((row) => {
    const start = Date.parse(row.time_utc);
    const close = number(row.close, 'close');
    if (start % MINUTE !== 0 || close <= 0) throw new Error('Expected a positive one-minute close');
    const open = number(row.open, 'open');
    const high = number(row.high, 'high');
    const low = number(row.low, 'low');
    if (open <= 0 || low <= 0 || low > Math.min(open, close) || high < Math.max(open, close)) {
      throw new Error(`Inconsistent OHLC in ${file}`);
    }
    return { at: start + MINUTE, open, high, low, close, volume: number(row.volume_usd ?? row.volume_usdc, 'volume'),
      volumeInBase: row.volume_usd === undefined };
  }));
}

export function loadRecordedMarkets(root) {
  const depeg = 'usdc-depeg-2023-03';
  const squeeze = 'hims-squeeze-2026-08';
  const pegPool = candles(root, depeg, 'uniswap_v3_usdc_usdt_0.05pct_1m.csv');
  const v3 = candles(root, squeeze, 'hims_usdg_v3_0.3pct_1m.csv');
  const v4 = candles(root, squeeze, 'hims_usdg_v4_0.9pct_1m.csv');
  return {
    [depeg]: {
      reference: candles(root, depeg, 'kraken_usdcusd_1m.csv'),
      referenceSource: 'Kraken USDC/USD',
      feePool: pegPool, feePoolSource: 'Uniswap v3 USDC/USDT 0.05%', feeRate: 0.0005,
      liquidity: chronological(readRows(root, depeg, 'curve_3pool_balances.csv').map((row) => ({
        at: Date.parse(row.time_utc), usdtSharePct: number(row.usdt_share_pct, 'USDT share'),
      }))),
      mood: chronological(readRows(root, depeg, 'crypto_fear_greed_daily.csv').map((row) => ({
        at: Date.parse(`${row.date_utc}T00:00:00Z`) + DAY, value: number(row.value, 'Fear & Greed score'),
      }))),
      position: { lower: 0.995, upper: 1.005, capital: 10_000, feeShare: 0.005 },
    },
    [squeeze]: {
      reference: v4, referenceSource: 'GeckoTerminal HIMS/USDG Uniswap v4',
      feePool: v4, feePoolSource: 'Uniswap v4 HIMS/USDG 0.9%', feeRate: 0.009,
      v3, v4,
      position: { lower: 27, upper: 33, capital: 10_000, feeShare: 0.005 },
    },
  };
}
