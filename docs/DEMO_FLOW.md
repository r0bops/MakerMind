# Demo flow and screens

The order of the demo, what is on screen at each step, and what still has to be built. This replaces the video outline in [DEMO.md](DEMO.md) section 11. The events, data, signals and bridge plan in DEMO.md still stand.

The screen described here is built at `/desk` in the dashboard (`packages/dashboard/app/desk`). Section 3 says what is real and what is simulated.

## 1. One screen, one mode switch

The whole demo is one page. A dropdown in the header picks the mode:

| Mode | Prices | Transactions | Label on screen |
|---|---|---|---|
| **Live desk** | Live reference price and a funded SaucerSwap pressure scenario | Scenario fills are simulated. Funded buys show a testnet receipt after confirmation. | `LIVE PRICE · SIMULATED FLOW AND FILLS` |
| **Backtest: USDC depeg, March 2023** | Recorded | Simulated | `RECORDED DATA · SIMULATED FILLS` |
| **Backtest: HIMS squeeze, August 2026** | Recorded | Simulated | `RECORDED DATA · SIMULATED FILLS` |

The layout is identical in all three modes. Only the data source changes, and the header names the event when a backtest is playing. The mode is also kept in the address (`/desk?mode=depeg`, `/desk?mode=hims`).

The site has a landing page at `/` (pitch line, "Open the dashboard", "Install the plugin"), the demo desk at `/desk`, and the owner's vault page with testnet receipts at `/vault`.

The desk is a still 3D scene on the left and a chat rail on the right. The header carries "Powered by Hedera".

| Part | What it shows |
|---|---|
| **Chart card** | Top left. *Price and ranges*: candlesticks that arrive one at a time, each venue's active range as a band, and the same ranges as a ladder of bars beside the price axis. *Payoff* (live only): the desk's value against simply holding at each price, with the cost of a move shaded and a line saying whether fees cover it at the current volatility. Each chart has a title and a one-line explanation. |
| **Agents** | A mesh: Analyst, Quant, Risk Officer, You and Executor around a Hedera HCS node. Messages are labelled chips that travel from speaker to listener: PROPOSAL, SCORES, ROUTE, APPROVED, VETO, APPROVE?, GO, SETTLED. The speaker shows who it is addressing and what it said. The HCS node counts messages recorded. |
| **x402 payment** | Between the Analyst and the Data service, in order: `GET /volatility`, `402 Payment Required`, `PAY 0.005 ℏ`, `200 OK · σ …`. The Data service shows the running spend against the budget. |
| **Capital** | A bar each for SaucerSwap, Robinhood, Uniswap and the vault, with logos and amounts. Capital moving is a stream of blocks from one bar to another. |
| **Chat rail** | Every step, in the agents' colours. The owner types guardrails and approval rules here and approves or rejects when asked. |

The view does not move on its own. The chat understands a fixed set of phrases; it is not a language model.

## 2. The walkthrough

Target length 3 minutes 50 seconds. The upload limit is four minutes.

| Time | Step | On screen | Say |
|---|---|---|---|
| 0:00–0:20 | Problem | Title, then the empty desk | Fixed-range strategies react late, and small LPs cannot staff a desk. |
| 0:20–0:40 | **Live: set up** | Pick the position. Pick a guardrail. Press Start. | "I choose what to deploy and the limits. That is all I do." |
| 0:40–1:25 | **Live: the loop** | Three venue tiles with live ranges. Agents light up in turn. A payment appears in Data bought. The log fills line by line with names. One rebalance settles with a link. | Name each agent as it lights up. Point at the payment and the receipt. |
| 1:25–2:10 | **Why it acts** | Open Scenarios → Buy pressure, choose +3% and follow the dashed projection on the price chart. Inspect the quoted spend for the funded pool. When enabled, run the buy and compare the requested target with the confirmed pool price and LP inventory. | "Providing liquidity is like selling an option. Fees are the premium. Movement is the cost." |
| 2:10–2:50 | **Backtest: USDC depeg** | Switch the dropdown. Timeline plays. Warning fires. The venue tile empties and the vault fills before the price breaks. | "The money is out of the protocol five hours before the pool price breaks." |
| 2:50–3:25 | **Backtest: HIMS squeeze** | Switch the dropdown. The desk pulls half, hedges into the premium, refuses to buy at the top, re-enters after. | "A rule-based rebalancer lost 38% here. The desk finished ahead." |
| 3:25–3:50 | Controls and close | Pause button, owner withdrawal, the public record | Ask LPs to run a shadow report. |

### Step: set up (live)

- **Position.** A dropdown of the vault's positions. For the demo there is one: `mNVDA / mUSD`, with its size.
- **Guardrail.** Three presets. Each one is a set of limits the Risk Officer enforces.
- **Approvals.** The owner chooses how much to be asked, once:

| Mode | What happens |
|---|---|
| Auto-approve inside the guardrail | The desk acts without a signature. This is the default. |
| Ask me for selected actions | The owner ticks the action types that need a click (for example hedges and moves between venues). Everything else runs. |
| Ask me every time | Every action waits for Approve or Reject. |

On chain, the vault now has a standing mandate (`setMandate`): the owner sets which actions run automatically, the largest withdrawal, the tick limits for new ranges, a fee cap, a daily action count and an expiry. Inside it the executor needs no per-action signature. Anything outside it still needs the owner's exact approval. Pausing the desk or a missed heartbeat clears the mandate. The mandate covers withdrawals and range changes; hedge trades still go through the owner-approved path until the swap is added to the vault.

| Preset | Share held in the stock token | Largest share on one venue | Largest single action | Data budget |
|---|---|---|---|---|
| Conservative | 40–60% | 50% | 30% of the position | 0.10 HBAR a day |
| Balanced | 35–65% | 70% | 60% | 0.25 HBAR a day |
| Active | 25–75% | 100% | 100% | 0.50 HBAR a day |

These numbers are proposals. The desk's Risk Officer enforces them. Setting them on the vault as a mandate when the owner presses Start is not connected yet.

### Step: the loop (live)

One pass of the loop, as the viewer sees it:

1. **Analyst** lights up: "reading prices on three venues". A payment row appears: what was bought, the price, the receipt link.
2. **Quant** lights up: a small table of the actions it scored against holding, with the winner highlighted.
3. **Risk Officer** lights up: `APPROVE` or `VETO`, with the reason. A veto stays visible.
4. **Executor** lights up: the transaction settles, the venue tile's range bar and share change, the link appears.

Every row in the log shows the time, the agent's name and the action. Receipt links appear once the executor is connected to testnet.

### Step: why it acts (live)

**The framing.** An LP position behaves like a *sold* option. It earns fees while the price stays put and loses against simply holding when the price moves. Say "selling an option on volatility", not "an option on volatility": the LP is the seller, and that is why high volatility is bad for it.

**Chart 1: payoff.** Price on the horizontal axis, position value on the vertical.
- A straight line for holding the tokens.
- A curve for the LP position, which sits below the line and bends most inside the range.
- The gap between them, shaded. This is what movement costs.
- The range edges and the current price marked.

When the desk resizes the range, the curve redraws: a wider range bends less and earns fees more slowly.

**Chart 2: fees against expected loss.** Two bars per hour: fees earned, and the expected loss to arbitrageurs. The loss grows with the square of volatility. The point where the bars are equal is the break-even volatility, marked on the dial.

**The dial.** A slider for hourly volatility, from 0.05% to 5%.
- It replaces the purchased volatility forecast with a test reading.
- The reading goes through the same loop as a real one. Nothing is scripted after that.
- Below break-even the desk resizes: a higher reading widens the ranges, a lower one narrows them. Above break-even no range pays, so the desk withdraws in steps the guardrail allows, then hedges down to the floor of its band.
- Every event caused by the dial is tagged `injected` in the log and in the public record, and the screen shows `TEST READING` while the dial is off its live value.

The width rule is the range planner's: half-width is twice the hourly volatility. The live reading comes from five-minute returns of the real NVDA pool on Robinhood Chain.

### Step: order book or pool

The desk has two ways to trade on Hedera, and it should choose between them for each action.

| Route | Certain to fill? | Cost | Use when |
|---|---|---|---|
| Swap on the pool | Yes | Pool fee plus price impact | The trade is urgent |
| Take from the order book | Yes, if there is depth | 12 bps plus the spread | The book's price beats the pool after fees |
| Rest a post-only order on the book | No | No fee; earns the spread if filled | The trade can wait |

How the choice is made:

- The Quant engine scores all three on one scale: expected cost in quote units.
- For a resting order, that includes the chance it does not fill and what the price could do while it waits. That waiting cost rises with volatility.
- So the dial drives this choice too. Low volatility: rest an order. High volatility: swap now.
- One hard rule from the Risk Officer: an exit or hedge triggered by a warning never rests.

The same comparison applies to deploying liquidity: a range in the pool, or resting quotes on the book.

**On screen.** A three-row card in the decision log for every trade: the three routes, the cost of each, and the chosen one highlighted. The rejected routes stay visible with the reason.

**What the real data says.** On 4 December the mainnet books had no trades in 24 hours, and the book's HBAR price was about 11% worse than the pool's. On real markets the desk will choose the pool almost every time. Show that as a result: "order book considered, declined, no fills expected". To show the other branch, our test trader fills the resting order on testnet, labelled as team test flow.

The order tooling (place, cancel, reconcile) is built. The SaucerSwap testnet order book API was returning errors on 4 December, so no order has been placed yet. If it stays down, the card uses recorded mainnet book quotes and the desk picks the pool.

### Step: USDC depeg (backtest)

- The timeline plays 10–13 March 2023 in about 30 seconds.
- Markers: bank failure announced 16:37; warning from the Curve pool 18:19; pool price breaks 0.99 at 00:05.
- At the warning, the agents light up, the venue tile drains to zero and the vault balance fills. This is the "money is out of the protocol" moment.
- The result panel shows four portfolios.

Backtest results from the build, starting from 10,000:

| Portfolio | Worst point | Final |
|---|---:|---:|
| Hold | 9,365 | 9,996 |
| Static LP | 8,815 | 10,140 |
| Rule-based LP | 9,095 | 10,999 |
| MakerMind | 9,756 | 10,007 |

Lead with the worst point: the desk's largest loss was 2.4%, against 11.8% for the static LP. Do not claim the best final value. The peg recovered, and the rule-based LP finishes highest because the model credits it 3,094 in fees. That fee figure comes from an assumed share of pool volume and looks too generous; check it before recording.

### Step: HIMS squeeze (backtest)

- The timeline plays 30–31 August 2026.
- The desk withdraws half its liquidity before the squeeze, sells into the premium as a hedge, refuses to recentre at the top (a visible veto), and re-enters with 65% once the price is back.

| Portfolio | Worst point | Final |
|---|---:|---:|
| Hold | 9,747 | 9,898 |
| Static LP | 9,799 | 10,230 |
| Rule-based LP | 5,864 | 6,189 |
| MakerMind | 9,799 | 10,297 |

This is the stronger result. The desk finishes first, and the rule-based LP loses 38%.

## 3. What is real and what is simulated

| Demo element | State | Left to do |
|---|---|---|
| Mode dropdown, three modes | The live desk opens on the verified view. The Scenarios menu includes testnet buy pressure, three simulations and two historical replays. | — |
| Position, guardrail and approval pickers | Built. Approvals work in all three modes. | Write the mandate to the vault on Start |
| Agent lanes, decision log, scores, route card | Built | Receipt links from real transactions |
| Live price and volatility | Real: NVDA pool on Robinhood Chain | — |
| Market pressure, payoff chart, fees against loss | Built. The desk shows the Hedera block used to simulate the swap and plots the actual receipt-block price after a confirmed buy. | — |
| Order book or pool choice | Built in scoring and on screen | Place the resting order on the SaucerSwap testnet book |
| Backtests | Built. Real recorded data, simulated fills. | — |
| Execution in live mode | **Simulated.** The desk decides on live data but does not send transactions. | Connect the executor to the vault's mandate functions |
| x402 payments in live mode | **Simulated** in the desk loop. One real purchase is recorded on the Vault page. | Call the signal service on each pass |
| Order flow between venues | **Simulated** | Flow bots on the test pools |
| Standing mandate on the vault | Contract and tests done (33 pass) | Redeploy the vault on Hedera testnet |
| SaucerSwap venue | Real vault and position on testnet | Run range changes under the mandate |
| Uniswap on Robinhood Chain | Real position: [#1102981](https://explorer.testnet.chain.robinhood.com/tx/0x82c8d884124b60eefb403c007e4ec85b84afffec3c1dac1cd60366af1b099bf6), 2 TSLA in a range just above the market. One-sided, because the faucet gives no USDG. | Hold it in a vault; resize it from the desk |
| Uniswap on Sepolia | Simulated | Deploy, or keep labelled |
| Bridge | Contracts, tests and route checks done | Deploy tokens, send one public transfer |

## 4. Decisions needed

1. **Approvals.** Decided: the owner picks auto, selected actions, or every time. The vault has a standing mandate for the auto path.
2. **Three live venues or one.** Only SaucerSwap is live today. Recommended: record with whatever is live by feature freeze, and label the other tiles `SIMULATED`. Do not hold the recording for the bridge.
3. **One script.** Decided: this document is the only demo script. The earlier `docs/DEMO_SCRIPT.md`, which opened with the depeg, has been removed; its testnet receipts are in `docs/DECISION_REPLAY.md` and `docs/X402_SIGNAL.md`.

## 5. Left to build, in order

| # | Piece | Rough effort |
|---|---|---|
| 1 | Redeploy the vault with the mandate; executor calls `executeMandateRangeChange` and `executeMandateReduction` from the desk loop on SaucerSwap | 4 h |
| 2 | Desk events from real transactions, with receipt links | 2 h |
| 3 | Real x402 purchase on each pass | 1 h |
| 4 | Resize the Robinhood Chain position from the desk | 3 h |
| 5 | Bridge transfer on public testnets; third venue | 5 h |

Step 1 is what turns the live desk from simulated to real. It needs the funded Hedera testnet keys.
