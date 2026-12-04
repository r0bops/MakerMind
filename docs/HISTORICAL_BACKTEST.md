# Historical liquidity backtest

One minute-by-minute simulator runs the March 2023 USDC depeg and August 2026 HIMS squeeze. Each run starts all four portfolios with the same assets, initially worth 10,000 quote units. The baseline portfolios hold those assets, leave the original LP position static, or recenter when the range breaks with a one-hour cooldown. The MakerMind portfolio follows the saved Analyst proposals and matching Risk Officer verdicts. The default run uses authored decisions, and the recorded model run uses local inference at the same checkpoints. [Decision fixtures](../packages/decision/fixtures/historical-agent-decisions.json) · [Team market data](https://github.com/r0bops/MakerMind/tree/b9a61021608b9f8e1c3a1687f61c6de29edfe8c5/data)

## Run it

```sh
git fetch origin design
market_data=$(mktemp -d)
git archive b9a61021608b9f8e1c3a1687f61c6de29edfe8c5 data | tar -x -C "$market_data"
node packages/decision/historical-backtest.mjs "$market_data/data"
node packages/decision/historical-backtest.mjs "$market_data/data" --fee-share=0.0005
node packages/decision/historical-backtest.mjs "$market_data/data" --fee-share=0
node packages/decision/historical-backtest.mjs "$market_data/data" --series > "$market_data/backtest.json"
npm test --prefix packages/decision
```

The report includes fills, vetoes, each portfolio's lowest and final value, costs, earned fees, and the last completed candle in each HIMS hour. `--series` adds every marked minute. The original fixture and the two sensitivity runs are deterministic and run without chain or model calls once the data is available.

## Assumptions

- The USDC position uses the Uniswap v3 0.05% USDC/USDT candles with an independent Kraken USDC/USD mark. USDT is valued at one dollar. The stock run simulates the HIMS/USDG v4 position and reports hourly closes and volume for both v3 and v4. USDG is valued at one dollar and the recorded v4 series also supplies the stock run mark.
- Positions use the recorded pool prices and concentrated-liquidity curves. An LP receives modeled fees only when the recorded candle stayed wholly in its active range. Fees use an assumed 0.5% share of reported pool volume at full deployment, scaled by modeled liquidity. Tick liquidity, trade direction, and actual depth are absent from the CSVs. Missing candles earn no fees.
- A proposal uses completed candles and can fill only at a later candle's opening price. At that point the simulator applies the execution price limits, a swap cap of 2% of the previous hour's known quote volume, fixed network costs of 2 quote units per executed action, and modeled swap costs of 10 bps for USDC and 95 bps for HIMS. The modeled HIMS closure and buy ceiling come from the replay fixture. Fees and fills are simulated, including all hedges and vetoes reported here. [Uniswap position math](https://github.com/Uniswap/v3-periphery/blob/main/contracts/libraries/LiquidityAmounts.sol)

## Authored decision results

Values are net of modeled costs. The worst value is each portfolio's own low point, which can occur at a different minute from the others.

| Event | Portfolio | Worst value | Final value | Modeled fee income |
| --- | --- | ---: | ---: | ---: |
| USDC depeg | Hold | 9,365.02 | 9,995.73 | 0.00 |
| USDC depeg | Static LP | 8,815.24 | 10,140.08 | 137.49 |
| USDC depeg | Rule-based LP | 9,094.59 | 10,999.09 | 3,094.10 |
| USDC depeg | MakerMind | 9,756.15 | 10,006.74 | 16.40 |
| HIMS squeeze | Hold | 9,746.92 | 9,898.16 | 0.00 |
| HIMS squeeze | Static LP | 9,798.72 | 10,230.01 | 344.88 |
| HIMS squeeze | Rule-based LP | 5,863.91 | 6,188.81 | 348.96 |
| HIMS squeeze | MakerMind | 9,798.72 | 10,297.24 | 257.50 |

In the depeg, the simulated withdrawal followed the observed Curve imbalance and filled at 18:20 UTC on March 10. The hedge filled at 21:24 at 0.999622. At the 07:16 UTC low on March 11, the MakerMind portfolio had lost 2.44% of starting capital. Holding had lost 6.35% and the static LP 11.85%. The static and rule-based portfolios finished ahead in the default run after the peg recovered. Reducing the modeled fee share from 0.5% to 0.05% brings the rule-based ending value from 10,999.09 to 8,330.74. With zero fees, MakerMind ends at 9,990.34 versus 9,995.73 for holding.

In the HIMS replay, the v4 hour-ending closes at 22:00, 23:00, 00:00, 01:00 and 02:00 UTC were 32.75, 34.48, 39.67, 32.89 and 29.15. MakerMind reduced liquidity, sold from idle inventory during the premium, vetoed a recenter proposal above the modeled anchor, and reopened at 29.15 after the assumed minting window resumed. Both events are in-sample scenario tests. The fee-share sensitivity and modeled timing limit what these runs establish about performance on other markets.

## Recorded local model run

At each of the seven preset checkpoints, the engine rebuilt the position from completed candles and earlier captured decisions. It sent a constrained menu to the Analyst and gave the Risk Officer a separate prompt with the exact proposal. The two roles used the same Qwen3 model and separate requests. The engine applied its own staleness, Curve imbalance and closed-mint checks before advancing. The artifact stores both prompts, every snapshot and menu, the raw model responses, and the decisions consumed by the simulator. The checkpoints were chosen for these scenarios, so the run measures behavior on these events. [Saved recording](../packages/decision/fixtures/historical-model-capture.json)

| Event | Approved and filled | Worst value | Final value | Final static LP value |
| --- | ---: | ---: | ---: | ---: |
| USDC depeg | 0 of 3 | 8,815.24 | 10,140.08 | 10,140.08 |
| HIMS squeeze | 2 of 4 | 9,798.72 | 10,192.72 | 10,230.01 |

The Analyst selected a 50% liquidity reduction at all seven checkpoints. The Risk Officer vetoed all three USDC proposals, leaving the portfolio exposed through the depeg. The HIMS portfolio executed two reductions and finished 37.28 quote units below the static LP after modeled costs. Both roles treated some fee/LVR ratios above one as unfavorable, and the Analyst sometimes described an imbalance while the input warning was false. These errors are retained in the recording. Two offline replays produced identical output.

Replay the saved responses offline with the same data folder used above.

```sh
node packages/decision/historical-backtest.mjs "$market_data/data" \
  --recording=packages/decision/fixtures/historical-model-capture.json
```

To record a new run, use the CPU build of llama.cpp `b12973` and the GGUF file from revision `daeb8e2d528a760970442092f6bf1e55c3b659eb`. The run used `Qwen3-1.7B-Q4_K_M.gguf` with SHA-256 `d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5`. [llama.cpp release](https://github.com/ggml-org/llama.cpp/releases/tag/b12973) · [Model revision](https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/tree/daeb8e2d528a760970442092f6bf1e55c3b659eb)

```sh
llama-server -m Qwen3-1.7B-Q4_K_M.gguf --alias Qwen3-1.7B-Q4_K_M \
  --host 127.0.0.1 --port 9931 --no-webui --reasoning off --ctx-size 4096 --parallel 1 --threads 6 --n-gpu-layers 0
```

Once the service is listening, save a new recording.

```sh
node packages/decision/capture-historical-model.mjs "$market_data/data" "$market_data/model-capture.json"
```
