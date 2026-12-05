# The demo

What the video and the dashboard show, how each part is made real, and the order to build it in. This document is the source of truth for the demo. Where the PRD's older effort table disagrees, this wins.

The order of the demo and the screen layout are in [DEMO_FLOW.md](DEMO_FLOW.md), which replaces section 11 below.

Facts below were checked on 4 December 2026. Anything marked *(verify)* has not been confirmed first-hand.

## Verified testnet walkthrough

Open `/onboard` and choose **Use demo wallet**, then **Testnet walkthrough**. The walkthrough verifies the first trader swap and liquidity reduction of the public Hedera depeg rehearsal. It links the proposal and risk verdict to HCS and checks the owner approval and restricted execution against the same terms. Historical prices drove this run. The swap and reduction settled on Hedera testnet.

**Verify another testnet swap** accepts a hash from the allowlisted SaucerSwap test pool. It verifies the router, successful receipt and exchange amounts before showing a preview. An independent reference is required before a new swap can authorize a reduction. The demo pair uses mock tokens.

**Explore market scenarios** opens the case selector on the LP desk. Quiet market, Price whipsaw and Liquidity shifts run the engine with simulated inputs. USDC depeg and HIMS squeeze open recorded backtests. **Buy pressure** quotes a 0.05% to 5% price rise using the funded SaucerSwap testnet pool. Compare the dashed target with the observed price. With funded trading enabled, submit a buy, follow its receipt, then inspect the pool price and LP inventory at the confirmation block. Refresh reads a new baseline.

For local funded buys, start PostgreSQL with `docker compose up -d --wait postgres`, then run `node --env-file=.env packages/decision/prepare-local-ledger.mjs`. Set `MAKERMIND_PRESSURE_DATABASE_URL`, the dedicated testnet trader’s `MAKERMIND_PRESSURE_TRADER_KEY` (0.0.11721056), and `MAKERMIND_PRESSURE_MAX_TRADES` in the local environment. A positive limit enables that many journaled buys across visitors and restarts. Each buy caps input at the lesser of 40 mmrUSD, wallet balance and router allowance, with a 6 HBAR transaction fee cap. Restart the dashboard after changing settings.

Select the Analyst, Quant, Risk Officer or Executor on the desk to see job starts and outcomes. The dashboard and workers must share `MAKERMIND_WORKER_ACTIVITY_DATABASE_URL` and the same desk owner. The log updates once per second while open.

**Fund the Hedera demo vault** opens the live setup for vault `0.0.11721194`. The existing LP owner signs the heartbeat, exact allowances and one mint approval for up to 5 mmrUSDC and 5 mmrUSD. The page recovers the active owner approval from Hedera after a reload. The restricted executor, `0.0.11719995`, can review the exact payable mint in their wallet or run the displayed local command. The checks bind the mint to the owner approval, live heartbeat, caps, and allowances. The team's existing testnet funding account is `0.0.10434865`.

**Use demo wallet** reads the demo vault's current SaucerSwap NFT custody, liquidity, and pool price at one Hedera block. The position uses native mock token balances alongside the desk's stable-unit total. If the Mirror Node index lags the chain, funding waits for custody confirmation before offering another mint.

**Live market check** is the first section of `/demo`. It reads the Robinhood TSLA/USDG reference, the Kraken USDG/USD conversion, and a size-specific Uniswap v4 quote for NFT `1103185`. The session, provider time, last actual market observation, quote block, price gap, and policy limit stay visible. Jev selects from the Quant menu, Luna Decision and Gemini Decision answer independently, and a separately prompted Gemini Risk Officer reviews the exact proposal. The panel shows the reviewer’s verdict, evidence-match, execution-safety and policy-headroom answers; the deterministic Risk Officer remains a separate, mandatory gate. On 5 December 2026 the result is a live **HOLD**: the equity market is closed, the reference is older than the policy, and the executable quote is 6701 bps away from the benchmark. The recorded trader swap and owner-approved #495 settlement follow below, labelled as historical testnet evidence. [Live decision evidence](LIVE_DECISION.md) · [Risk Officer veto replay](evidence/risk-officer-veto-2026-12-05.json)

## 1. What it shows

Four capabilities, on one dashboard:

1. **Dynamic rebalancing and range resizing.** The desk widens, narrows and moves its price ranges, and shifts liquidity between pools and venues as conditions change.
2. **A pre-emptive reaction to a disaster.** It gets out before the price breaks.
3. **An appropriate hedge.** A separate, sized trade that changes what the owner holds.
4. **The agents at work.** Which agent is acting, what it paid for, what it decided and why.

Three runs:

| Run | What it is | Market data | Transactions | Capabilities shown |
|---|---|---|---|---|
| **1. Depeg backtest** | USDC, 10–13 March 2023 | Real, recorded | Simulated | Pre-emptive exit, hedge |
| **2. Stock-token backtest** | HIMS weekend squeeze on Robinhood Chain, 30–31 August 2026 | Real, recorded, from the two actual Uniswap pools | Simulated | Range resizing, moving between pools, refusing to chase, hedge |
| **3. Live desk** | A stock token on three testnets, running now | Live reference price; simulated order flow | **Real testnet transactions, including a bridge transfer** | Rebalancing across venues, range resizing, hedge, paid data |

The two backtests run the same agents and the same engine as the live desk, against recorded data, and play back at speed. They need no chain, so they are repeatable and cheap to build. The live desk is where the Hedera transactions, the bridge and the payments are real.

## 2. Run 1: the USDC depeg (backtest)

The position is a tight-range USDC/USDT position on Uniswap v3. All times are UTC. The prices and pool balances come from the data in `data/usdc-depeg-2023-03/`.

| Time | What happened | What a watcher could see | What the desk does |
|---|---|---|---|
| 10 Mar 16:37 | Silicon Valley Bank is placed in receivership | A primary-source announcement about a bank the coin's issuer listed among its reserve banks *(verify the issuer's reserve report)* | Buys the imbalance and volatility signals. Removes part of its liquidity. |
| 10 Mar 18:19 | Traders start leaving USDC | The largest stablecoin pool elsewhere (Curve 3pool) starts to tip: USDT falls from 34% of the pool to 29% within the hour, then to 25% by 20:21. The Uniswap price is still above 0.999. | Removes the rest of its liquidity. |
| 10 Mar 21:35–22:15 | First price drift | Uniswap slips below 0.999 at 21:35 and 0.997 at 22:15. Kraken trades below 0.995 at 22:02. Curve's USDT share is 19% at 21:21 and 9% an hour later. | **Hedge:** converts part of its USDC to USDT while the price is still above 0.997. |
| 11 Mar 00:05 | **The pool price breaks 0.99** | — | Already out. |
| 11 Mar 03:11 | The issuer discloses $3.3B held at the bank | — | — |
| 11 Mar 07:15–07:55 | The low: 0.874 on Kraken, 0.87 on Uniswap | — | — |
| 12 Mar 22:15 | US regulators guarantee the bank's deposits | — | — |
| 13 Mar 12:56 | Price back above 0.99 | The price rules pass again | Puts liquidity back. |

The desk is fully out **more than five hours before the pool price breaks**, on signals that were public at the time. The times in this table were checked against the files in `data/`, using five-minute medians for Uniswap.

**Three lines on the chart:** MakerMind, a static position, and simply holding. The static position turns entirely into USDC as the price falls through its range, so at the low it is down about 13%. Holding half of each is down about 6.5%. MakerMind, with most of its USDC converted, is down a small fraction of that.

**Say this before a judge asks.** USDC recovered. A static LP who could wait three days ended close to where they started. The agent's value here is the loss it avoided at the worst point, and the outcome it would have avoided had the peg not come back, as happened with TerraUSD in 2022. Show the worst-point loss, and say so.

## 3. Run 2: the HIMS weekend squeeze (backtest)

A real event on the venue this product targets. The data in `data/hims-squeeze-2026-08/` is minute-by-minute from the two actual HIMS/USDG pools on Robinhood Chain: a Uniswap v3 pool with a 0.3% fee and a v4 pool with a 0.9% fee.

The stock closed at $28.84 on Friday *(verify)*. Stock tokens cannot be minted at the weekend, so nobody could create new tokens to sell into a price spike. On Sunday evening supply was locked up and the price ran.

| Time (UTC) | What happened in the pools | What the desk does |
|---|---|---|
| Sat–Sun | Price steady around $29.50. Minting is closed until Monday. | **Weekend posture:** wider range, less deployed. Records Friday's close as the anchor. |
| Sun 21:00 | Price jumps to $32.60 within the hour, with spikes far higher. | Sees a price well above the anchor while minting is frozen. **Does not move its range up to follow.** |
| Sun 22:00–23:00 | Hourly closes of $34 then about $40–44. Trading in the v3 pool dries up ($327 in the 23:00 hour) while the v4 pool takes $414k. | **Resizes:** offers its HIMS for sale in a wide range above the market, and places no buy orders up there. **Moves between pools:** shifts active liquidity from the dead v3 pool to the v4 pool. **Hedge:** sells HIMS into the premium, down to the lowest stock holding the mandate allows. |
| Mon 00:43 | Minting resumes. The premium collapses. | — |
| Mon 01:00–02:00 | Price back to about $29.40. | Buys back to its target mix. Returns the range to normal width. |

**Three strategies on the chart:**

- **Static position.** Sells all its HIMS as the price leaves its range, then sits idle and earns nothing during the busiest hours.
- **Rule-based rebalancer** ("when out of range, recentre"). Buys HIMS to recentre near the top. Anything it bought at the 23:00 close of $43.54 was worth $29.36 two hours later, a loss of about a third on that inventory.
- **MakerMind.** Sells into the spike, earns fees where the trading went, and buys back at the anchor.

This is the complaint from the LP interviews, in real data: fixed rules made things worse.

**Honest notes.** The spike was a supply squeeze on a small token float, not a news event. Some one-minute prints reached $115–133 on very little volume. Use hourly closes, not the highest prints, when quoting the move.

## 4. Run 3: the live desk

One stock token, three testnets, running in real time during the recording.

**What is real and what is simulated**

| Part | Status |
|---|---|
| The agents, their decisions and the Hedera record of them | Real |
| Liquidity, swap and bridge transactions on the three testnets | Real testnet transactions |
| Payments for signals | Real x402 payments on Hedera testnet |
| The reference price | **Live**, from the real NVDA stock-token pools on Robinhood Chain mainnet, which trade around the clock |
| Order flow in our test pools | **Simulated** by our own bots, and labelled as such |
| The tokens | Test tokens we issue: `mNVDA` and `mUSD` |

**Why a stock token works at the weekend.** US markets are closed while this is recorded, and stock price feeds stop updating. The real stock-token pools on Robinhood Chain keep trading: the two main NVDA pools did about $18M in volume in a day. The live desk reads their price, so the demo shows the product's own point, which is that someone has to price the weekend.

**Venues**

| Venue | Chain | How the desk reaches it |
|---|---|---|
| SaucerSwap V2 | Hedera testnet (296) | Position manager through `MandateVault` |
| Uniswap | Robinhood Chain testnet (46630) | Contracts directly. Not in Uniswap's API. Uniswap v4 is reported to be deployed there at the mainnet addresses *(verify on the explorer)*; if it isn't, deploy v3 ourselves. |
| Uniswap v3 | Ethereum Sepolia (11155111) | Uniswap's own deployment; Trading API for swaps |

**Two helper bots, kept separate from the desk's accounts**

- **Price keeper.** Trades each test pool toward the live reference price, so on-chain prices move.
- **Flow bot.** Sends trades to each pool. Its volume rotates between venues on a schedule, which gives the desk something to follow.

**What the desk does, continuously**

| Decision | Driven by | On screen |
|---|---|---|
| **Resize the range** | The volatility forecast. Calm market, tighter range; rising volatility, wider range. | The band on the price chart widens or narrows |
| **Recentre the range** | Price near the edge, and only if extra fees beat the cost | The band shifts, or a card says "declined: costs more than it earns" |
| **Move liquidity between venues** | Where the volume is, compared with the expected loss to arbitrageurs on each venue | Allocation bars shift between venue columns |
| **Bridge funds** | A venue's idle inventory is too low for the allocation the desk wants | A transfer travels between venue columns and shows "in transit" until it lands |
| **Hedge** | The owner's mix of stock and dollars leaves its band | The gauge needle returns to the edge of the band |
| **Stand down** | Fear rising, price invalid, or a warning trigger | Liquidity pulled; the reason on a card |

## 5. Signals the agents use

The agents do not trade on these directly. Each one changes a number in the decision: the volatility forecast, the size of the penalty for uncertainty, or how much may be deployed.

| Signal | Source | What it changes |
|---|---|---|
| **Expected loss to arbitrageurs (LVR)** against expected fees | Computed by the quant engine from the volatility forecast and the position's range | The main test. If expected fees per hour are below expected LVR per hour, providing liquidity loses money. Shown as one ratio. |
| **Volatility forecast** | Computed from one-minute prices. Start with an exponentially weighted average (EWMA, decay 0.94); add HAR-RV if time allows. Implied volatility as a cross-check: Deribit's DVOL for crypto, VIX for stocks. | Range width; the LVR estimate |
| **Fear and greed** | Crypto Fear & Greed Index (alternative.me, daily, free). For stocks, VIX (FRED or Cboe, daily, free). CNN's index has no official API. | A market mood: calm, nervous or stressed. A worse mood means a larger uncertainty penalty, a wider minimum range and a lower limit on deployed funds. Never a direction to trade. |
| **Imbalance on a leading venue** | Curve 3pool balances (depeg); volume share per pool (stock token) | An early warning that fires before the price moves |
| **Premium to the anchor** | Stock-token price against the last close while minting is closed | Marks a dislocation. Blocks buying above the anchor. |
| **Calendar** | Mint and redemption windows, market hours, scheduled announcements | Acting before a known risk |

**Paid over x402.** The volatility forecast, the LVR estimate and the imbalance signal are served by our own signals service, and the Analyst pays for each call on Hedera testnet from a wallet with a spending cap. The Analyst only buys when a trigger says the answer could change the decision. The same service is what a protocol would pay for, so this is the business model on screen.

## 6. The agents, and what the dashboard shows

| Agent | Kind | Does |
|---|---|---|
| **Analyst** | AI model | Watches the calendar, headlines and signals. Buys data. Proposes. |
| **Quant** | Deterministic code | Forecasts volatility, estimates LVR, scores every option against holding. |
| **Risk Officer** | AI model plus hard rules | Approves, vetoes, or sends to the owner. |
| **Executor** | Restricted signer | Carries out approved actions on each venue, bridges, reconciles. |

**One event stream.** Every step an agent takes is written as one event: time, agent, type, a one-line summary, the data, and a link to the transaction and the Hedera record if there is one. Backtests and the live desk write the same events, and the dashboard only draws the stream. The agent view, the decision log and the charts are three ways of reading it. The Hedera audit record is the same events.

Event types: `SIGNAL`, `PAYMENT`, `PROPOSAL`, `SCORES`, `VERDICT`, `EXECUTION` (add, remove, resize, recentre, swap, bridge sent, bridge received), `STATE`.

**The screen**

| Area | Shows |
|---|---|
| **Top strip** | Which run this is, the clock, the market mood, and a ticker of warnings |
| **Agent lanes** | One lane per agent. A lane lights up while that agent is working. Arrows between lanes show the proposal going to the Quant, the scores going to the Risk Officer, and the verdict going to the Executor. A veto is a red arrow back. |
| **Payments** | When the Analyst buys a signal, a coin travels from its wallet to the signals service with the amount. A meter shows spend against the cap. Each payment links to its Hedera transaction. |
| **Venues** | A column per venue with deployed and idle bars. Liquidity moving between venues is drawn as a flow. A bridge transfer shows as in transit until it arrives. |
| **Price and ranges** | The price line with each position's range as a band. Bands visibly widen, narrow and shift. A marker at each action. |
| **Hedge gauge** | The owner's mix against the mandate's band |
| **Fees vs LVR** | One ratio. Above 1, providing liquidity pays. Below 1, it loses. |
| **Results** | MakerMind against a static position, a rule-based rebalancer, and holding |
| **Decision log** | Cards as they happen: trigger, options scored, verdict, action, links. A drawer shows the raw events. |

## 7. The bridge

**LayerZero V2**, with our test tokens deployed as omnichain tokens (OFTs) on all three testnets. It is the only bridge with a direct route for every pair, and defaults are already set in every direction.

| Chain | LayerZero ID | Endpoint |
|---|---|---|
| Hedera testnet | 40285 | `0xbD672D1562Dd32C23B563C989d8140122483631d` |
| Sepolia | 40161 | `0x6EDCE65403992e310A62460808c4b910D972f10f` |
| Robinhood Chain testnet | 40451 | `0x3acaaf60502791d199a5a5f0b173d78229ebfe32` |

- **Steps:** deploy the token on each chain, connect each to the other two (`setPeer`, six calls), set the receive gas, then `quoteSend` and `send`. Track transfers on testnet.layerzeroscan.com. About 3–5 hours.
- **Expected transfer time:** 1–3 minutes *(verify; no test transfer has been sent)*.
- **Hedera specifics:** the fee quote comes back in tinybars but the transaction value is in weibars, so multiply by 10^10. A Hedera-native (HTS) token must have 8 decimals or fewer. **Check first whether SaucerSwap V2 pools accept a plain ERC-20 token.** If they don't, use the HTS connector from the scaffold-hbar `bridge` template.
- **Do first:** send one transfer Hedera to Robinhood Chain and one back. Whether LayerZero's relayers are live on the Robinhood testnet side is the unconfirmed part.
- **Fallbacks, in order:** (1) the same tokens with our own relayer, using the mock verifier and executor from the scaffold-hbar `bridge` template, labelled "testnet relayer, team-operated"; (2) Axelar, which also connects all three; (3) Chainlink CCIP through Sepolia, at 20 minutes or more per hop.

**Rules for bridging**
- Tokens only move between the owner's own vaults. The destinations are fixed when the mandate is set.
- Funds in transit count against the exposure budget until they arrive.
- A transfer takes minutes, so the desk moves idle funds ahead of need. It never waits on a bridge to get out of a position.

## 8. Uniswap tools and APIs

| Tool | Used for | Notes |
|---|---|---|
| **uniswap-ai** skills (`uniswap-trading`, `uniswap-driver`, `uniswap-viem`) | Build time: help our coding agents write the integration | `npx skills add Uniswap/uniswap-ai`. Not a runtime service. |
| **`pay-with-any-token`** skill | The pattern for paying x402 charges | Part of `uniswap-trading` |
| **Trading API** | Hedge swaps on Sepolia; quotes on Robinhood Chain mainnet | `https://trade-api.gateway.uniswap.org/v1`: `/check_approval`, `/quote`, `/swap`. API key from the Uniswap developer dashboard. Supports Sepolia and Robinhood Chain mainnet, **not** Robinhood Chain testnet. |
| **Liquidity API** | Creating and changing positions where supported | `https://liquidity.api.uniswap.org`: `/lp/create`, `/lp/increase`, `/lp/decrease`, `/lp/claim_fees`, `/lp/pool_info`. Returns unsigned transactions. Per-chain coverage *(verify)*. |
| **`@uniswap/v3-sdk`, `@uniswap/v4-sdk`, `@uniswap/sdk-core`** | Range and amount math everywhere, including SaucerSwap V2, which uses the same math | — |
| **Contracts directly, with Permit2** | Robinhood Chain testnet, where no API reaches | Permit2 is `0x000000000022D473030F116dDEE9F6B43aC78BA3` on every chain |
| **Live pool prices** | The weekend reference price | Read `slot0()` on the v3 pool, or `StateView.getSlot0(poolId)` for v4, on `https://rpc.mainnet.chain.robinhood.com`. Or GeckoTerminal's free API. |
| **`llms.txt`** | Docs for coding agents | `https://developers.uniswap.org/llms.txt` |

**Sepolia (v3):** Factory `0x0227628f3F023bb0B980b67D528571c95c6DaC1c` · Position manager `0x1238536071E1c677A632429e3655c799b22cDA52` · SwapRouter02 `0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E` · QuoterV2 `0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3`

**Robinhood Chain mainnet, NVDA reference pools:** NVDA/USDG v3 0.05% `0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3` · NVDA/WETH v3 0.05% `0x62ab521f71431f78ac374cdbadc6cda3c8916b6c` · NVDA token `0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC`

**For the Uniswap prize.** The exact requirements could not be read automatically; open the ETHGlobal prizes page and confirm them. Earlier ETHGlobal events required a public repo, a `FEEDBACK.md` and the developer feedback form. Material for `FEEDBACK.md` from building this: no API or docs for Robinhood Chain testnet; no official subgraph for Robinhood Chain; unclear chain coverage for the Liquidity API; no runtime tool for agents; Sepolia addresses hard to find.

## 9. Data

Everything in `data/` was downloaded from public sources on 4 December 2026. See `data/README.md` for the method.

| File | What | Source |
|---|---|---|
| `usdc-depeg-2023-03/uniswap_v3_usdc_usdt_0.05pct_1m.csv`, `…_0.01pct_1m.csv` | One-minute prices and volume from every swap in the two Uniswap v3 USDC/USDT pools | Ethereum event logs |
| `usdc-depeg-2023-03/curve_3pool_balances.csv` | Balance of each coin in Curve's 3pool, about every hour | Ethereum archive calls |
| `usdc-depeg-2023-03/kraken_usdcusd_1m.csv`, `kraken_usdcusdt_1m.csv` | One-minute candles built from every trade | Kraken public API |
| `usdc-depeg-2023-03/crypto_fear_greed_daily.csv` | The daily index | alternative.me |
| `usdc-depeg-2023-03/deribit_btc_dvol_hourly.csv` | Hourly implied volatility | Deribit public API |
| `hims-squeeze-2026-08/hims_usdg_v3_0.3pct_1m.csv`, `hims_usdg_v4_0.9pct_1m.csv` | One-minute prices and volume for the two real pools | GeckoTerminal public API |

GeckoTerminal only serves the last 180 days, so the HIMS data cannot be downloaded again after about late February 2027. Binance has no USDC/USDT data before 11 March 14:00, so it misses the break; that is why Kraken is used.

**If a macro shock is wanted instead of HIMS:** the tariff crash of 3–9 April 2025 (VIX 30 to 52, a weekend gap, then a 9.5% rebound day). One-minute stock bars are free from Alpaca with a key. No tokenized-stock pools existed then, so the pools would be simulated.

**Live feeds for the recording weekend:** the Robinhood Chain NVDA pools for the stock token; Chainlink on Hedera testnet for HBAR/USD `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a`, USDC/USD `0xb632a7e7e02d76c0Ce99d9C62c7a2d1B5F92B6B5` and USDT/USD `0x06823de8E77d708C4cB72Cbf04495D67afF4Bd37` *(verify on-chain)*; Kraken's public API for fast crypto prices. Do not use Pyth: its price API now needs a key, its stock feeds stop at weekends, and it no longer supports Hedera.

## 10. Build order

Each step can be shown on its own. Steps 1–3 need no chain at all.

| # | Step | Gives you |
|---|---|---|
| 1 | Event stream, dashboard shell, and the backtest engine (position math, the static and rule-based baselines) on the depeg data | Run 1 on screen |
| 2 | The HIMS data on the same engine | Run 2 on screen |
| 3 | The Analyst and Risk Officer in the loop, with their responses recorded so backtests replay identically. Agent lanes and decision cards. | The multi-agent view |
| 4 | Signals service and x402 payments on Hedera testnet | Paid data, visible |
| 5 | **In parallel from hour 0:** the bridge smoke test | Proof the bridge works, or an early switch to the fallback |
| 6 | Live desk on SaucerSwap: vault, executor, Hedera record, price keeper and flow bot | Run 3 on one venue. **This is what the Hedera prize requires.** |
| 7 | Second venue (Uniswap on Robinhood Chain testnet) and bridging between the two | Cross-venue rebalancing, live |
| 8 | Third venue (Uniswap on Sepolia) | All three |

**If time runs out, cut from the bottom.** A venue that isn't live runs as a labelled simulation inside the same dashboard. Never cut step 6.

**The honest risk.** This is a lot for two people in about two days, and no code exists yet. Steps 1–4 and 6 are the submission. Steps 7–8 make it better.

## 11. Video outline (under four minutes)

| Time | Scene |
|---|---|
| 0:00–0:20 | The problem, with the HIMS chart: a rule-based rebalancer bought the top |
| 0:20–1:05 | **Run 1, depeg.** Warnings arrive, lanes light up, a payment flies, liquidity comes out more than five hours early, the hedge fires. Three lines. Say the peg came back. |
| 1:05–1:50 | **Run 2, HIMS.** Weekend posture, the spike, the range resized to sell only, liquidity moved to the pool where the trading went, the hedge, the buy-back. |
| 1:50–3:10 | **Run 3, live.** Real-time: range resizing, liquidity moving between venues, a bridge transfer in transit and landing, a hedge. Click one decision through to HashScan and the Hedera record. Labels: live price, simulated flow, real transactions. |
| 3:10–3:40 | Why Hedera, the customers, and the ask |

## 12. Check before relying on it

- The ETHGlobal prizes page: the exact Uniswap requirements, and the deadline. One source gave the event dates as 3–10 December, which does not match 6 December.
- That the USDC issuer's reserve reports named the bank before 10 March 2023.
- HIMS's Friday close of $28.84, against a stock data source.
- LayerZero relayer liveness on Robinhood Chain testnet (the smoke test).
- Whether Uniswap v4 is really deployed on Robinhood Chain testnet.
- Whether SaucerSwap V2 pools accept a plain ERC-20 token.
- GeckoTerminal's attribution terms, since its data is committed to the repo.

## Sources

- Depeg timeline: [Federal Reserve note](https://www.federalreserve.gov/econres/notes/feds-notes/in-the-shadow-of-bank-run-lessons-from-the-silicon-valley-bank-failure-and-its-impact-on-stablecoins-20251217.html) · [The Block, issuer disclosure](https://www.theblock.co/post/218971/circle-says-3-3-billion-of-usdc-reserves-are-with-silicon-valley-bank)
- HIMS squeeze: [defiprime](https://defiprime.com/tokenized-stock-float-squeeze)
- LayerZero deployments: https://metadata.layerzero-api.com/v1/metadata/deployments
- Uniswap: [AI tools](https://developers.uniswap.org/docs/uniswap-ai/overview) · [Trading API](https://developers.uniswap.org/docs/trading/swapping-api/getting-started) · [Liquidity API](https://developers.uniswap.org/docs/liquidity/liquidity-provisioning-api/integration-guide) · [v4 deployments](https://developers.uniswap.org/docs/protocols/v4/deployments)
- Robinhood Chain: [price feeds](https://docs.robinhood.com/chain/oracles-and-price-feeds) · [bridging](https://docs.robinhood.com/chain/bridging)
- Signals: [alternative.me](https://api.alternative.me/fng/) · [FRED VIX](https://fred.stlouisfed.org/series/VIXCLS) · [Deribit API](https://docs.deribit.com/)
