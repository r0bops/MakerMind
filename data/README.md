# Market data

Recorded data for the two backtests in [docs/DEMO.md](../docs/DEMO.md). All of it comes from free public sources and was downloaded on 4 December 2026. Times are UTC.

## `usdc-depeg-2023-03/`

USDC losing its peg, 10–14 March 2023.

| File | Rows are | Columns | Source |
|---|---|---|---|
| `uniswap_v3_usdc_usdt_0.05pct_1m.csv` | One minute of swaps in the Uniswap v3 USDC/USDT 0.05% pool (`0x7858E59e0C01EA06Df3aF3D20aC7B0003275D4Bf`) | open, high, low, close (USDT per USDC), volume in USDC, number of swaps | Ethereum `Swap` event logs, blocks 16,794,062–16,822,492 |
| `uniswap_v3_usdc_usdt_0.01pct_1m.csv` | The same for the 0.01% pool (`0x3416cF6C708Da44DB2624D63ea0AAef7113527C6`) | as above | as above |
| `curve_3pool_balances.csv` | A reading of Curve's 3pool (`0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7`) every 300 blocks, about hourly | DAI, USDC and USDT balances; USDC and USDT share of the pool | Ethereum archive calls to `balances(i)` |
| `kraken_usdcusd_1m.csv`, `kraken_usdcusdt_1m.csv` | One-minute candles built from every trade | open, high, low, close, volume in USDC, number of trades | Kraken public `Trades` API |
| `crypto_fear_greed_daily.csv` | One day | index value and label | alternative.me |
| `deribit_btc_dvol_hourly.csv` | One hour | open, high, low, close of Deribit's bitcoin implied-volatility index | Deribit public API |

Notes:
- Minutes with no swaps or trades have no row.
- Uniswap timestamps are interpolated between block times read every 300 blocks, so they are accurate to about a minute.
- Uniswap price is `(sqrtPriceX96 / 2^96)^2` after each swap. USDC is token0 and both tokens have 6 decimals.
- Binance is not used: it has no USDC/USDT data before 11 March 14:00, so it misses the break.

## `hims-squeeze-2026-08/`

The HIMS stock-token squeeze on Robinhood Chain, 29 August – 1 September 2026.

| File | Rows are | Columns | Source |
|---|---|---|---|
| `hims_usdg_v3_0.3pct_1m.csv` | One minute in the Uniswap v3 HIMS/USDG 0.3% pool (`0xc8c90d3a1c1a24967e773ac2ad0d456ba3e31f64`) | open, high, low, close (USD), volume in USD | GeckoTerminal public API |
| `hims_usdg_v4_0.9pct_1m.csv` | The same for the Uniswap v4 0.9% pool (pool ID `0x68d4f28f1432e0ad714658853edb2e6b0b1ac4060355ff3d169fea656b1d1c52`) | as above | as above |

Notes:
- Some one-minute highs reach $115–133 on very little volume. Use closes, or hourly closes, when describing the move.
- GeckoTerminal serves only the last 180 days, so this data cannot be downloaded again after about late February 2027.
- Data from GeckoTerminal. Check its attribution terms before publishing results built on it.
- Not included: the stock's own Friday close and Monday open. Get them from a stock data source.

## How it was downloaded

One Python script using only the standard library: paged requests to each public API, and `eth_getLogs` and `eth_call` against a public Ethereum archive endpoint in chunks of 100 blocks. No API keys were used.
