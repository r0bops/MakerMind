# Design decisions

Answers to the design questions in the [roadmap](https://github.com/r0bops/MakerMind/issues/1) that can be settled on paper. Each section says which issue it answers and what evidence the issue still needs before it can close.

Values marked **(proposed)** are defaults for Adrija to confirm or change. Nothing here has been run on testnet yet.

| Issue | Status after this document |
|---|---|
| [#2](https://github.com/r0bops/MakerMind/issues/2) Define the 60% action | Decided on 4 December 2026 (section 1). |
| [#23](https://github.com/r0bops/MakerMind/issues/23) Choose the demo scenario | Proposed in section 6: both markets, with early-warning triggers. Still needs the two dated events chosen. |
| [#6](https://github.com/r0bops/MakerMind/issues/6) When a price is safe for sizing | Rules defined. Still needs the three fixtures and a test. |
| [#15](https://github.com/r0bops/MakerMind/issues/15) Order-book fill economics | Documented from the SaucerSwap RFC. Still needs measured fills. |
| [#18](https://github.com/r0bops/MakerMind/issues/18) Treasury approval and recovery | Default policy drafted. Still needs a real treasury to agree it. |
| [#20](https://github.com/r0bops/MakerMind/issues/20) Align pitch and PRD | Template and video decisions recorded; PRD updated. Pitch PDF edits and final labels wait for [#10](https://github.com/r0bops/MakerMind/issues/10). |

---

## 1. What the 60% liquidity action changes (#2)

**The action:** call `decreaseLiquidity` on the vault's SaucerSwap V2 position for **60% of the position's liquidity units (`L`)**, then `collect` the released tokens **to the vault**.

| Field | Value |
|---|---|
| Quantity and unit | 60% of the position's liquidity `L` (the `uint128 liquidity` of the position NFT) |
| Position | The single `tSTOCK`/USDC position NFT held by `MandateVault` |
| What does not change | Tick bounds, fee tier, NFT owner (the vault) |
| End state | Position liquidity = 40% of the starting `L`, same ticks. The released `tSTOCK` and USDC, plus accrued fees, sit idle in the vault, where the owner can withdraw them. |
| Not part of this action | No swap and no hedge |

We say "remove 60% of the position's liquidity". We do not say "reduce the range by 60%": the range (tick interval) stays the same.

### What it does to exposure

At a fixed price and fixed ticks, removing 60% of `L` releases 60% of each token held in the position.

- **Risk from providing liquidity falls by 60%.** The remaining position earns 40% of the fees and suffers 40% of the loss to arbitrageurs (LVR). This is the risk the action targets: on a weekend shock the pool price can be stale and the desk can't hedge, so being a passive counterparty is expensive.
- **Directional exposure to the stock token does not fall.** The released `tSTOCK` still belongs to the owner. Immediately after the action the owner holds the same number of stock tokens as before: 40% inside the position and 60% idle in the vault.
- **After the action the two parts behave differently.** The 40% still in the pool keeps rebalancing as the price moves (it buys the stock token as the price falls). The 60% in the vault stays fixed.

So the honest one-line description is: *"cut our liquidity-provision risk by 60%; our stock-token holding is unchanged."*

### Why 60% and not everything

The size is an output of the quant engine, not a fixed rule. The engine scores a grid of sizes (keep all, remove 30%, 60% or 100%) against holding, and the demo fixture is built so that 60% wins. Three things stop the answer from being "remove everything":

- **Fees are not all lost.** Our share of the pool's fees falls by less than 60% when other LPs also pull back, and the remaining 40% still earns from ordinary traders.
- **The position stays open.** Keeping the NFT means liquidity can be added back with `increaseLiquidity` once the risk has passed, with no burn and no new mint fee.
- **The risk penalty grows faster than the position.** The first units removed take away the most risk; the last units cost more in lost fees than they save.

The decision card in the demo shows all four sizes with their scores, so a judge can see that the number was chosen.

### What a hedge would change

If the mandate also wants less directional exposure, that is a **separate, explicitly sized second action**: swap a stated amount of the collected `tSTOCK` to USDC. It is ranked by the quant engine like any other option, after swap fee and price impact at executable depth. In the weekend scenario the Risk Officer is expected to reject it, because depth is thin and the swap would cost more than the risk it removes. The demo's base action therefore has no swap.

### Worked example (illustrative; the #5 replay fixture will pin exact ticks and decimals)

Position: price 250 USDC per `tSTOCK`, range 225–275, worth 10,000 USDC.

| | `tSTOCK` | USDC | Value at 250 |
|---|---|---|---|
| Position before | 19.0232 | 5,244.20 | 10,000 |
| Position after (40% of `L`) | 7.6093 | 2,097.68 | 4,000 |
| Collected to the vault (60%) | 11.4139 | 3,146.52 | 6,000 |
| **Owner's total after** | **19.0232** | **5,244.20** | **10,000** |

If the price then moves, before fees and costs:

| Price moves to | Hold the starting tokens | Keep the full position | Remove 60% |
|---|---|---|---|
| 225 (−10%) | 9,524 | 9,255 (−269 vs hold) | 9,417 (−108 vs hold) |
| 212.5 (−15%) | 9,287 | 8,741 (−546 vs hold) | 9,068 (−218 vs hold) |
| 275 (+10%) | 10,476 | 10,232 (−243 vs hold) | 10,378 (−97 vs hold) |

The shortfall against holding shrinks by exactly 60% in every case. The action wins when the fee income given up on the removed 60% is smaller than that saving plus gas. When expected fees are higher than the expected shortfall, keeping the full position wins, and the replay in #5 must include such a case.

---

## 2. When a price is safe to use for sizing (#6)

### The mark for the first pair (`tSTOCK`/USDC on SaucerSwap V2 testnet)

| Field | Value |
|---|---|
| Reference source | An oracle price for the underlying stock in USD (Pyth or Chainlink on Hedera). **Record the exact feed ID here when it is chosen at build time.** |
| Pool source | The pool's own price: current tick (`slot0`) and a 5-minute time-weighted average (TWAP) **(proposed)** |
| Currency | USD per one whole `tSTOCK`. USDC is treated as 1 USD only while its own mark is within 0.995–1.005 **(proposed)**. |
| Decimals | USDC 6. `tSTOCK` 8 **(proposed)**: HTS supply is a 64-bit integer, so 18 decimals isn't practical. The oracle's exponent is read from the feed and never hard-coded. |
| Timestamp | The oracle's publish time and the consensus timestamp of the pool read, both stored in the decision record |

### Three states

| State | Conditions | What the desk may do |
|---|---|---|
| **VALID** | Reference age ≤ 60 s; oracle confidence interval ≤ 0.5% of price; pool spot within 1.0% of pool TWAP; pool TWAP within 1.5% of the reference **(all proposed)** | Any action the mandate allows |
| **CLOSED** | The reference is older than 60 s **because its market is closed** (inside the published closure window), and the pool spot is within 1.0% of the pool TWAP | Hold, remove liquidity, cancel or widen quotes, withdraw. **No action that adds risk.** Sizing uses the pool TWAP with a larger uncertainty penalty. |
| **INVALID** | Anything else: stale while the market is open, zero or negative price, confidence too wide, spot far from TWAP, decimals or feed mismatch, USDC off its peg | Hold only. Open quotes are cancelled. |

**"Adds risk"** means: increasing liquidity units, narrowing a range, increasing an order's size, or tightening a spread.

**The owner's exit is never gated by a price.** Pause, revoke and withdraw work in every state.

The CLOSED state matters for this product. A stock oracle stops updating on weekends by design, so a plain staleness check would treat the weekend as an outage. The weekend is exactly when the desk needs to keep reasoning, but only in the risk-reducing direction.

### Still needed to close #6
Three recorded fixtures (valid, stale, divergent) and a test showing that an invalid mark blocks a risk-adding action while an owner withdrawal still succeeds.

---

## 3. SaucerSwap order-book fill economics (#15)

This is desk research. No MakerMind order has been placed yet.

### What is documented
From SaucerSwap's V3 calibration RFC (9 July 2026) and routing docs, as read on 4 December 2026. Re-check before quoting them in the pitch.

- The book's market maker quoted both sides for 25 days and received **zero external fills**. The RFC blames missing order-book routing, weak maker incentives and settlement costs.
- DOVU/HBAR fees: **0.80% taker, 0.20% maker rebate**. The RFC caps maker rebates at 25%. Minimum order is about 350 HBAR.
- Unified quote selection sends a swap to **either** the AMM or the order book, never split. The book wins only if its all-in price is at least **0.05% better**, the quote is fresh and the order can be filled in full.

### When a quote is worth posting
A taker's all-in cost on the book is the maker's half-spread plus the 0.80% taker fee. On the AMM it is the pool fee plus price impact. With the 0.05% rule, a MakerMind quote is only routed when:

> AMM pool fee + AMM price impact for that size  >  half-spread + 0.80% + 0.05%

So against a 0.30% pool, a quote is reached only by orders large enough to move the AMM price by more than about 0.55% plus our half-spread. In practice that means **large orders relative to AMM depth, or pairs whose AMM pool charges 1%**. For small orders in a deep pool the book cannot win, however tight the quote.

For the desk, posting is better than leaving the same inventory in the AMM or idle only when:

> fill probability × (half-spread + rebate) − expected loss to informed flow − inventory cost − settlement cost  >  the value of the best alternative use

### Missing observations
- Whether unified quote selection is actually deployed (the docs conflict)
- The current fee schedule for each market, and settlement cost per fill
- Any external fill data since the September routing change
- Order-size distribution on the pairs we would quote

### Measurement rule
Tag every order with the desk's own account IDs. A fill counts as **external** only when the taker is not a team account. Report external fills, team-generated fills and unfilled quote time separately.

---

## 4. Who can approve and recover capital for a treasury (#18)

A default policy for a protocol treasury. A real treasury will change the numbers, and the issue stays open until one has agreed them.

The treasury's Hedera account uses a native **threshold key** (for example 2 of 3 signers). Signatures for an approval are collected on a scheduled transaction, so signers don't need to be online together.

| Role | Who | Can do | Cannot do |
|---|---|---|---|
| **Owner** | Treasury account, threshold key, 2 of 3 **(proposed)** | Raise limits, approve large moves, revoke the executor, withdraw, rotate keys | — |
| **Guardian** | Any single treasury signer | Pause the vault; lower a limit | Move funds, raise limits, unpause |
| **Executor** | MakerMind's restricted key | Risk-checked actions inside the mandate, on allow-listed venues | Withdraw to any address, change limits, hold position NFTs, act while paused |
| **Analyst, Risk Officer** | AI agents | Propose, veto, escalate | Sign any transaction over funds |
| **Heartbeat** | Scheduled call on the network | Switch the vault to withdraw-only when the agent is silent | Move funds |

The rule behind the table: **reducing risk needs one signer; adding risk or moving funds needs the threshold.**

### When a signer is unavailable
- **One of three missing:** nothing changes. Two signers still meet the threshold.
- **An approval isn't signed in time:** the scheduled transaction expires (24 hours **(proposed)**) and the move does not happen. No approval means no action.
- **The agent or MakerMind's servers are down:** the heartbeat puts the vault in withdraw-only mode. The owner can still revoke and withdraw.
- **Below the threshold permanently (two keys lost):** funds would be stuck. Guard against it at onboarding by naming a recovery address with a 7-day delay **(proposed)** that any remaining signer can cancel.

### Recovery procedure
1. Any signer pauses the vault.
2. The owner revokes the executor.
3. The owner withdraws: position NFTs are unwound to tokens, or transferred in kind, to the treasury account.
4. The withdrawal and the reason are recorded on the mandate's HCS topic.

### Still needed to close #18
The limits and this procedure agreed with the intended treasury, and a test or signed policy linked from the issue.

---

## 5. Aligning the pitch and the PRD (#20)

### Template
The pitch promises a published scaffold-hbar template. The PRD treats it as stretch work.

**Decision (proposed):** the submission says "published template" only if `npx scaffold-hbar@latest --template r0bops/MakerMind` installs and runs from a clean machine. If that check hasn't passed by feature freeze, the pitch and README say "template release planned" instead. The PRD now says this in its non-goals and in §4.

### Video and pitch length
The bounty allows up to 5 minutes, but ETHGlobal's upload accepts **2–4 minutes**, and live finalist judging gives 4 minutes plus 3 for questions. The PRD's script is now cut to 4 minutes.

### Live, replayed or planned
As of this document nothing has run on testnet. Update this table as issues close, and use the same labels in the README, video and pitch.

| Capability | Status today | Evidence needed for "live" |
|---|---|---|
| Agent decision and execution on SaucerSwap V2 | Planned | [#10](https://github.com/r0bops/MakerMind/issues/10): HashScan receipt, HCS record, reconciled balances |
| Owner-recoverable custody | Planned | [#4](https://github.com/r0bops/MakerMind/issues/4) |
| Decision replay against holding | Planned | [#5](https://github.com/r0bops/MakerMind/issues/5) |
| Owner approval bound to the action | Planned | [#7](https://github.com/r0bops/MakerMind/issues/7) |
| Heartbeat and owner withdrawal | Planned | [#8](https://github.com/r0bops/MakerMind/issues/8) |
| Uniswap position on Robinhood Chain testnet | Planned | [#12](https://github.com/r0bops/MakerMind/issues/12), [#14](https://github.com/r0bops/MakerMind/issues/14) |
| x402 data purchase | Planned | [#19](https://github.com/r0bops/MakerMind/issues/19) |
| Agent identity (HCS-14) | Planned | [#21](https://github.com/r0bops/MakerMind/issues/21) |
| SaucerSwap V3 order-book quoting | Planned | [#27](https://github.com/r0bops/MakerMind/issues/27) |
| 1inch Aqua strategy; Aqua0 policy API | Planned | [#28](https://github.com/r0bops/MakerMind/issues/28) |
| Decision trail on HCS | Planned | [#24](https://github.com/r0bops/MakerMind/issues/24) |
| Agents coordinating over HCS-10 | Planned | [#26](https://github.com/r0bops/MakerMind/issues/26) |
| Owner dashboard and onboarding | Planned | [#25](https://github.com/r0bops/MakerMind/issues/25) |

### Edits the pitch PDF still needs
- Page 1 and page 4: the template wording, per the decision above.
- Page 2: describe the action in the units from section 1 of this document.
- Page 4: remove the idea that an executor may hold a position; state owner-recoverable custody.

---

## 6. Demo scenario and what triggers the agent (#23)

**Proposed.** The demo shows both markets with one desk and one mandate: a forex-stablecoin position, which is what the 17 interviewees run, and a stock-token position, which is the "why now". Each scene shows a different kind of early warning.

### Acting early: four kinds of trigger

The agent is early when it acts on **information about future volatility**, before the pool price has moved. A scheduled announcement or a closing hedge route tells you the next hour will be riskier without telling you the direction, and that is enough: the loss to arbitrageurs grows with the square of the price move, in either direction.

| # | Trigger | Known in advance? | Source | When the agent acts |
|---|---|---|---|---|
| 1 | **Scheduled event**: central-bank rate decision, inflation release, company earnings | Yes | Event calendar (central-bank and exchange calendars; a fixture file in the repo for the demo) | 15–60 minutes before |
| 2 | **A hedge or redemption route is about to close**: forex market close on Friday, stock-token mint/burn window closing on Saturday 02:00 CET, bank holidays | Yes | Issuer and market calendars | Before the route closes, while exits are still cheap |
| 3 | **Primary-source headline**: a company's regulatory filing, a central-bank statement, a stablecoin issuer's notice | No | Official feeds (SEC EDGAR filings, central-bank press feeds, issuer notices). *Check each endpoint and its access rules at build time.* | After the headline, before the pool price moves |
| 4 | **On-chain warning**: pool price drifting from the reference, depth falling, one-sided flow | No | Pool and oracle | As it happens. This is the reactive backstop. |

Each trigger gives the quant engine two numbers: an **expected move** and a **time window**. The engine re-scores every option with the higher volatility for that window. It acts only if the best option beats holding after the fees given up and the cost of removing and later restoring liquidity. If it doesn't, the agent does nothing and records why.

For triggers 1 and 2 the Analyst buys an expected-move signal over x402 only when the calendar flags an event. That is the paid-data story: the agent pays for evidence when the evidence can change the decision.

### Rules for news

- **A headline can only make the desk safer.** News may trigger holding, removing liquidity, or widening and cancelling quotes. Adding risk needs a valid price (section 2), never a headline alone. A fake or planted story can therefore cost some fees and nothing more.
- **Primary sources act alone; secondary headlines need two sources.** A single unconfirmed headline allows at most a partial reduction.
- **Headline text is untrusted input.** The Analyst turns it into a fixed structure (asset, direction, materiality, source type, confidence). The Risk Officer and the engine see only that structure.
- **Selling is never triggered by news.** A swap is a separate, sized action that must pass the price rules.

### The two scenes

Both positions are on SaucerSwap V2 testnet, in the same vault. Market data is replayed from two real, dated past events and labelled as replay on screen. The transactions are real testnet transactions.

**Scene 1: forex stablecoin, before a scheduled decision (trigger 1).**
Position: `tEUR`/USDC in a tight range. The calendar shows a rate decision in 45 minutes.
1. An earlier minor data release appears first. The engine scores it, holding wins, and the agent does nothing. This is the control case.
2. For the rate decision, the Analyst buys the expected-move signal. The expected move is larger than the range, so the position would end up entirely in the losing currency.
3. The desk removes most of its liquidity **before the announcement**.
4. After the announcement, volatility settles and the desk adds the liquidity back.

What it shows: the full cycle of stepping back and returning, on the interviewees' own market. A fixed-range strategy would have sat through the announcement.

**Scene 2: stock token, a weekend headline (triggers 2 and 3).**
Position: `tSTOCK`/USDC. It is Saturday: the stock market is closed and the token cannot be minted or redeemed. A primary-source headline arrives. The pool price has not moved yet, because nobody has traded on it.
1. The Analyst proposes withdrawing everything and selling the stock tokens.
2. The Risk Officer vetoes it: selling into a thin pool costs more than the risk it removes, and a headline may not trigger a sale.
3. The approved action is the one in section 1: **remove 60% of the position's liquidity, no swap.** The decision card shows the four sizes and their scores.

What it shows: the veto changing the outcome, and the agent acting before informed traders reach the pool.

**Close: safety.** A larger reallocation waits for the owner's signature. The agent process is killed and the vault switches to withdraw-only. The owner withdraws.

### Choices still to make
- **Which two past events to replay.** Pick real, dated ones with public price history, so nobody has to trust invented numbers. Don't attach an invented negative headline to a real company.
- **Whether `tEUR` should stand for a specific euro stablecoin.** A generic test token is safer unless a partner wants to be named.
- **Whether the stock-token scene also runs on Robinhood Chain.** That depends on [#12](https://github.com/r0bops/MakerMind/issues/12).

---

## Open questions

None at the moment. The remaining demo choices are listed at the end of section 6.

## Decided

- **The 60% action (4 Dec 2026).** Remove 60% of the position's liquidity units, same ticks, tokens to the vault, no swap. See section 1.
- **One stack (4 Dec 2026).** scaffold-hbar with Foundry and the Docker Compose services with PostgreSQL are layers of the same system. The template supplies the contracts and the Next.js app; the decision and executor workers and PostgreSQL run beside them under Docker Compose. See [TECH_STACK.md](TECH_STACK.md).
- **No ENS track (4 Dec 2026).** Agent identity uses Hedera's standards (HCS-14 identifiers linked to HCS-11 profiles). ENS is removed from [TRACKS.md](TRACKS.md).
