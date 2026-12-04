# Recorded market signals

The local signal service reads the recorded USDC depeg and HIMS squeeze series and returns the inputs, estimates and recommendation available at a requested UTC timestamp. The paid x402 sandbox can deliver the calculated USDC signal at 04:37 UTC on 10 March 2023. The Analyst used it to change a replay recommendation from maintaining deployment to pulling back. [Hedera testnet payment proof](X402_SIGNAL.md#calculated-depeg-signal)

## Inputs and calculations

| Signal | Calculation and position assumptions |
| --- | --- |
| Hourly volatility | EWMA of squared one-minute log returns with decay 0.94 over 60 completed minutes. Seed with the first squared return and multiply the final minute variance by 60 to get hourly variance. Use Kraken USDC/USD or GeckoTerminal's HIMS/USDG v4 closes. Carry the last completed close for up to five minutes and leave the forecast unavailable for longer gaps. The suggested half-width is twice the hourly standard deviation, rounded up and clamped to 10–2,500 bps. |
| Fees versus LVR | Use `L × sqrt(price) × hourly variance / 4` for local in-range LVR, where `L` comes from a modeled position worth 10,000 quote units at the mark and the configured range. Estimate the fee flow from previous-hour pool volume × fee tier × assumed 0.5% share. The USDC example values USDT at one dollar and converts the reported USDC volume at the decision mark. Ranges are 0.995–1.005 for USDC and 27–33 for HIMS. A ratio below one recommends pulling back. Out-of-range positions have zero local fee and LVR estimates, an undefined ratio and a zero deployment recommendation. |
| Market mood | The Crypto Fear & Greed daily value is eligible from the following UTC date to avoid same-day look-ahead. Values above 45 are calm, 36–45 nervous and 35 or below stressed. Deployment caps are 85%, 65% and 40% respectively. No VIX series ships in the HIMS data, so that result reports unavailable and applies the 40% cap. |
| Leading venue | On the depeg, compare the last two available Curve 3pool snapshots. A drop of at least four percentage points in USDT share, or a share below 25%, blocks deployment in the replay. On HIMS, report each Uniswap venue's trailing-hour volume and the v4 share. |

The range, fee share, mood thresholds and caps are replay assumptions. The LVR estimate is local to the marked price and the fee estimate uses a fixed share of volume. These figures do not model individual fills, forecast boundary crossings, or estimate realized LP returns. [LVR model](https://arxiv.org/abs/2208.06046) · [Team data and sources](https://github.com/r0bops/MakerMind/blob/b9a61021608b9f8e1c3a1687f61c6de29edfe8c5/data/README.md)

## Reproduce the decisions

Use the `data/` folder from [the team's design snapshot](https://github.com/r0bops/MakerMind/tree/b9a61021608b9f8e1c3a1687f61c6de29edfe8c5/data) and start the loopback service from the repository root.

```sh
node packages/decision/signal-service.mjs /path/to/data
curl -fsS 'http://127.0.0.1:4028/signals?event=usdc-depeg-2023-03&at=2023-03-10T04:37:00Z'
curl -fsS 'http://127.0.0.1:4028/signals?event=hims-squeeze-2026-08&at=2026-08-31T00:00:00Z'
npm test --prefix packages/decision
```

| Recorded checkpoints, UTC | Change in the recommendation |
| --- | --- |
| 10 March 2023 04:36 to 04:37 | The fee/LVR ratio fell from 1.054 to 0.972. On the same position assumptions the deployment recommendation went from 65% to zero. |
| 10 March 2023 17:00 to 22:30 | Higher volatility increased the recommended range half-width from 10 to 154 bps. |
| 10 March 2023 17:00 to 11 March 00:00 | The usable recorded mood moved from nervous (44) to stressed (34), cutting the mood cap from 65% to 40%. The imbalance gate independently set deployment to zero at midnight. |
| 10 March 2023 18:20 | Curve's USDT share had fallen by 4.03 percentage points to 29.38%. The recommendation blocked deployment while the Kraken mark was still 0.9999. |
| 31 August 2026 00:00 | The trailing hour assigned 99.92% of the observed two-pool HIMS volume to v4. The v4 mark was out of the modeled range, so the displayed recommendation kept deployment at zero. |
