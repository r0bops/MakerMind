# Risk Officer replay comparison

Both runs start with the same 40.158964 mock base tokens and 15.774048 mock quote tokens. They share the same 55–65% target band, mark, route model, size limit, and 0.12 USD transaction cost per trade. The route model assumes 0.876% execution loss from the reference in both windows. Opening and closing prices are recorded Kraken USDC/USD trades. The fixed benchmark sells 10% of starting base immediately and uses the same route and costs. Holding carries the starting tokens through the window.

The deterministic engine recommends a sale under the 1,000-basis-point downside it already uses for the hedge replay. The Risk Officer tests the same recommendation against an alternate 25-basis-point move and vetoes it if the estimated risk reduction falls below the cost. Those are the two stress assumptions from the earlier hedge experiment. This replay uses a deterministic checker for the Risk Officer. It measures the effect of its challenge and uses no model-generated verdict. [Original hedge replay](DECISION_REPLAY.md#directional-hedge-on-hedera-testnet)

| Window (UTC) | Hold | Fixed 10% sale | Deterministic rules | With Risk Officer |
| --- | ---: | ---: | ---: | ---: |
| March 11, 2023, 02:00–08:00, 0.9920 to 0.9059 | 52.154053 USD | 52.344924 USD | 52.324031 USD | 52.154053 USD |
| March 15–16, 2023, 00:00–00:00, 0.9996 to 0.9996 | 55.916948 USD | 55.761782 USD | 55.763445 USD | 55.916948 USD |

The rules chose to sell in both windows. The Officer vetoed both recommendations. The first veto gave up a profitable hedge, and the fixed sale led after the depeg. In the later held-out window, the Officer avoided an unnecessary trade and matched holding. The held-out market samples follow the end of the depeg data used elsewhere in the project. These two observations show the tradeoff of challenging a single stress forecast. [Held-out data](../packages/decision/fixtures/usdc-risk-holdout-kraken-2023-03.json) · [Kraken API](https://docs.kraken.com/api-reference/market-data/get-recent-trades)

```sh
node packages/decision/risk-officer-replay.mjs
```

The desk’s USDC depeg and HIMS replay views include **Compare replay outcomes**. Each compares the same 10,000 USD initial portfolio against holding, a fixed-range LP and a rule-based LP. The maximum drawdown uses every minute’s mark before chart downsampling. Network and swap costs use the settings in each replay. Data purchases and unobserved execution costs are excluded. The separate March 15–16 inventory hedge comparison uses its own starting balance and includes the case without the Risk Officer.

Regenerate the displayed outputs from the tracked candle files and held-out Kraken trades:

```sh
node packages/decision/historical-backtest.mjs data --series | node packages/dashboard/scripts/build-backtests.mjs
```
