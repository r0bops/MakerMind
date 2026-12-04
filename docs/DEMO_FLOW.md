# Demo flow and screens

The order of the demo, what is on screen at each step, and what still has to be built. This replaces the video outline in [DEMO.md](DEMO.md) section 11. The events, data, signals and bridge plan in DEMO.md still stand.

"Built" below refers to the `feat/testnet-mvp` branch as of 4 December 2026 (pull request #40).

## 1. One screen, one mode switch

The whole demo is one page. A dropdown in the header picks the mode:

| Mode | Prices | Transactions | Label on screen |
|---|---|---|---|
| **Live desk** | Live reference price, plus the volatility dial | Real testnet transactions | `LIVE · TESTNET` |
| **Backtest: USDC depeg, March 2023** | Recorded | Simulated | `RECORDED DATA · SIMULATED FILLS` |
| **Backtest: HIMS squeeze, August 2026** | Recorded | Simulated | `RECORDED DATA · SIMULATED FILLS` |

The layout is the same in all three modes, so the viewer learns it once. Only the data source changes. The dashboard already has a two-option "Event source" dropdown on the Agent activity tab; this extends it to three options and moves it to the header.

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ MakerMind    Mode [ Live desk ▾ ]                   LIVE · TESTNET    Wallet │
├──────────────────────────────────────────────────────────────────────────────┤
│ Position [ mNVDA / mUSD · 10,000 ▾ ]   Guardrail [ Balanced ▾ ]   [ Start ]  │
├───────────────────────────────────────┬──────────────────────────────────────┤
│ VENUES                                │ AGENTS                               │
│ SaucerSwap     Uniswap        Uniswap │ Analyst → Quant → Risk → Executor    │
│ Hedera         Robinhood      Sepolia │ (the one working is lit, with its    │
│ 45%  ▁▃█▃▁     35%  ▁▃█▃▁     20%     │  current task written under it)      │
│ range bar and price marker per venue  │                                      │
├───────────────────────────────────────┼──────────────────────────────────────┤
│ WHY                                   │ DATA BOUGHT            0.05 / 0.25 ℏ │
│ payoff curve · fees against expected  │ volatility forecast   0.025 ℏ  link  │
│ loss · volatility dial (live only)    ├──────────────────────────────────────┤
│                                       │ DECISION LOG                         │
│ RESULT against holding, static LP     │ 14:02:11 Analyst  proposes widen …   │
│ and a rule-based LP                   │ 14:02:12 Quant    +0.42 against hold │
│                                       │ 14:02:14 Risk     APPROVE            │
│                                       │ 14:02:19 Executor settled  link      │
└───────────────────────────────────────┴──────────────────────────────────────┘
```

In backtest modes the top strip becomes a timeline with play, pause and speed, and the dial is hidden.

## 2. The walkthrough

Target length 3 minutes 50 seconds. The upload limit is four minutes.

| Time | Step | On screen | Say |
|---|---|---|---|
| 0:00–0:20 | Problem | Title, then the empty desk | Fixed-range strategies react late, and small LPs cannot staff a desk. |
| 0:20–0:40 | **Live: set up** | Pick the position. Pick a guardrail. Press Start. | "I choose what to deploy and the limits. That is all I do." |
| 0:40–1:25 | **Live: the loop** | Three venue tiles with live ranges. Agents light up in turn. A payment appears in Data bought. The log fills line by line with names. One rebalance settles with a link. | Name each agent as it lights up. Point at the payment and the receipt. |
| 1:25–2:10 | **Why it acts** | Payoff curve. Turn the volatility dial up: the range widens. Turn it down: it narrows. The hedge route switches from order book to pool. | "Providing liquidity is like selling an option. Fees are the premium. Movement is the cost." |
| 2:10–2:50 | **Backtest: USDC depeg** | Switch the dropdown. Timeline plays. Warning fires. The venue tile empties and the vault fills before the price breaks. | "The money is out of the protocol five hours before the pool price breaks." |
| 2:50–3:25 | **Backtest: HIMS squeeze** | Switch the dropdown. Range widens, liquidity moves to the busier pool, the desk refuses to buy at the top. | "A rule-based rebalancer lost 38% here. The desk finished ahead." |
| 3:25–3:50 | Controls and close | Pause button, owner withdrawal, the public record | Ask LPs to run a shadow report. |

### Step: set up (live)

- **Position.** A dropdown of the vault's positions. For the demo there is one: `mNVDA / mUSD`, with its size.
- **Guardrail.** Three presets. Each one is a set of limits the Risk Officer and the vault enforce.

| Preset | Share held in the stock token | Largest share on one venue | Largest single action | Data budget |
|---|---|---|---|---|
| Conservative | 40–60% | 50% | 30% of the position | 0.10 HBAR a day |
| Balanced | 35–65% | 70% | 60% | 0.25 HBAR a day |
| Active | 25–75% | 100% | 100% | 0.50 HBAR a day |

These numbers are proposals. The dashboard has an exposure preset picker today, but it is a preview and is not connected to what the vault enforces. It needs connecting.

### Step: the loop (live)

One pass of the loop, as the viewer sees it:

1. **Analyst** lights up: "reading prices on three venues". A payment row appears: what was bought, the price, the receipt link.
2. **Quant** lights up: a small table of the actions it scored against holding, with the winner highlighted.
3. **Risk Officer** lights up: `APPROVE` or `VETO`, with the reason. A veto stays visible.
4. **Executor** lights up: the transaction settles, the venue tile's range bar and share change, the link appears.

Every row in the log shows the time, the agent's name, the action and a link. The agent lanes, the payment meter and the hedge gauge are built. They currently play recorded history; the live feed is partly connected.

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
- Above break-even the desk widens the range, or pulls liquidity if no range pays. Below it, the desk narrows.
- Every event caused by the dial is tagged `injected` in the log and in the public record, and the screen shows `TEST READING` while the dial is off its live value.

The range planner already does this calculation (half-width is twice the hourly volatility). In its preview, 4.96% hourly volatility widens to ticks −1020 to 1020 and 0.046% narrows to −300 to 300. Those replacements have not yet settled on testnet.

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
- The desk widens the range as volatility rises, moves liquidity to the pool that has the volume, and refuses to recentre at the top.

| Portfolio | Worst point | Final |
|---|---:|---:|
| Hold | 9,747 | 9,898 |
| Static LP | 9,799 | 10,230 |
| Rule-based LP | 5,864 | 6,189 |
| MakerMind | 9,799 | 10,297 |

This is the stronger result. The desk finishes first, and the rule-based LP loses 38%.

## 3. What is built and what is not

| Demo element | State on `feat/testnet-mvp` | Left to do |
|---|---|---|
| Mode dropdown | Two options (recorded, live) on one tab | Three options, in the header, driving every panel |
| Position and guardrail pickers | Vault view, deposit and pause work. Preset picker is a preview. | Connect presets to the enforced limits |
| Agent lanes, log, payment meter, hedge gauge | Built. Plays recorded history. | Finish the live feed |
| x402 payment | One real 0.025 HBAR purchase, with a cap that blocks the next | Buy on each loop in live mode |
| SaucerSwap venue | Real exits, a real hedge swap, a seeded range position | Settle a range replacement on testnet |
| Uniswap on Robinhood Chain | A mint rehearsed on a local fork. A third-party pool inspected. | A funded position of our own on the public testnet |
| Uniswap on Sepolia | Simulated | Deploy, or keep it labelled as simulated |
| Bridge | Contracts, tests and route checks done | Deploy tokens, send one public transfer |
| Payoff chart and dial | Range planner exists | Both charts, the dial, the `injected` tag |
| Order book or pool choice | Fee study done. Order tooling built. | Add the three routes to the scoring. Route card. |
| Backtests | Engine and both results done | Show them in the dashboard with a timeline |

## 4. Decisions needed

1. **Approvals in live mode.** The vault needs the owner to approve each exact action. A loop that waits for a wallet click on every step will not look autonomous. Recommended: a small approver service signs with the owner's testnet key when an action is inside the chosen guardrail. The contract does not change, and each action is still individually approved on chain. The screen says "approved automatically inside guardrail".
2. **Three live venues or one.** Only SaucerSwap is live today. Recommended: record with whatever is live by feature freeze, and label the other tiles `SIMULATED`. Do not hold the recording for the bridge.
3. **Which document Rob's script follows.** `docs/DEMO_SCRIPT.md` on the build branch opens with the depeg. This document opens with the live desk. One has to go.

## 5. Build order for the new pieces

| # | Piece | Rough effort |
|---|---|---|
| 1 | Header dropdown driving all panels; backtest results as events with a timeline | 4 h |
| 2 | Approver service; guardrail presets connected to limits | 3 h |
| 3 | Live loop on SaucerSwap: price, paid signal, range replacement, hedge | 5 h |
| 4 | Payoff chart, fees against loss, volatility dial | 4 h |
| 5 | Route comparison (pool, take, rest) in scoring and in the log | 3 h |
| 6 | Second venue live on Robinhood Chain testnet | 4 h |
| 7 | Bridge transfer on public testnets; third venue | 5 h |

Steps 1 to 4 are the video. Steps 5 to 7 improve it.
