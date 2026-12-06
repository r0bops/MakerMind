# MakerMind — Hackathon PRD

**Tracks:** ETHGlobal Agentic Markets — Hedera: *Smartest DeFi Agent* ($4k / $2k / $1k) and Uniswap Foundation: *Build with Uniswap*
**Tagline:** Plug-and-play agentic market making for independent LPs and bootstrapped DeFi protocols.
**Team:** Adrija Chakravorty (product & quantitative risk) · Roberto (engineering lead)
**Build window:** 72 focused hours, AI-assisted: scaffold-hbar (`payments-scheduler` base), Hedera harness spec recipes, Hedera Skills and AI coding agents
**Decisions and review:** answers to the open design questions are in [docs/DECISIONS.md](docs/DECISIONS.md); the independent technical review is on the [`second-opinion` branch](https://github.com/r0bops/MakerMind/blob/second-opinion/SECOND-OPINION.md).
**Last updated:** 2026-12-06. Every external fact is footnoted in [Sources](#sources). Anything marked *(verify)* still needs checking on-chain before you rely on it.
**How to read this after the build:** sections 2, 3 and 7 were written as a plan on 3–4 December. On 6 December they were brought in line with what shipped; where the build differs from the plan, the row says so. The [README](README.md) is the reference for the current build, and [docs/JUDGE_GUIDE.md](docs/JUDGE_GUIDE.md) lists the public records.

---

## 1. Problem Statement

DeFi made *market making* open to anyone, but not *market-making intelligence*. Matching, routing and deploying liquidity are solved infrastructure problems. Deciding **where, when, how much and at what price** to supply liquidity is a quantitative-finance problem, and most LPs lose at it:

- In 17 Uniswap v3 pools holding 43% of v3 TVL, LPs earned **$199.3M in fees but lost $260.1M to impermanent loss**. They were **$60.8M worse off than simply holding** [S1].
- Arbitrageurs trading against stale prices cost LPs a continuous loss (loss-versus-rebalancing, LVR) that grows with price volatility [S2]. Fees have to beat it, and fixed strategies don't measure it.
- On Hedera, SaucerSwap's V3 order-book RFC reported **"over 25 days of continuous two-sided quoting, the book's market maker received zero external fills"** [S3]. Opening a market is not the same as making it liquid.

**What 17 independent LP interviews told us** (forex-stablecoin LPs, $100k to a few million dollars deployed):

1. **Rule-based deployment makes LVR worse.** Static ranges and fixed rebalance triggers react late and on a fixed schedule. Arbitrageurs profit from exactly that predictability.
2. **No access to desk-grade risk models.** Professional desks have calibrated inventory, volatility, fill-probability and tail-risk models. Independent LPs face the same risks without them.
3. **Constant monitoring that they can't staff.** Running liquidity well needs attention around the clock. These LPs, and bootstrapped protocols, have no quant or ops team.
4. **Capital stuck in one place.** Liquidity sits in one pool or venue and can't move to where the economics are best. This hurts LP returns *and* the capital efficiency of protocols that need depth.

**Protocol-side evidence:** **Aqua0** (named partner; on-chain FX liquidity infrastructure for stablecoins, built on Uniswap v4 hooks and 1inch Aqua/SwapVM [S4]) and a second, confidential DeFi protocol partner both identified the missing intelligence layer as what blocks them from moving past a proof of concept.

**Why now: markets that never close, with hedging routes that do**
- Nasdaq and NYSE Arca target **23/5 equity trading from Sunday 6 December 2026** (night session from 9 pm ET) [S5].
- Robinhood Stock Tokens trade on-chain **24/7**, but only authorised participants can mint or burn, and only **Monday 02:00 to Saturday 02:00 CET** [S6]. On weekends, a stock token trades with **no primary hedging or redemption route**, and a market maker has to price that gap.
- Since October 2026, HashPack users can trade tokenized AAPL, NVDA, TSLA and SPY on Hedera via SODAX [S7] *(trade-press source)*.
- Tokenized stocks are a **$3.86B market with 5.08M holders and $90.5B in monthly transfer volume** [S8].
- Forex stablecoins have the same mismatch. BIS WP 1340 finds persistent gaps between stablecoin-implied and official FX rates; a 1% rise in net stablecoin inflows widens the gap by about 40 bp [S9].

**Target users:**
- **Primary:** independent LPs with $100k to a few million dollars deployed (forex stablecoins, tokenized equities)
- **Secondary:** bootstrapped DeFi protocols and treasuries that need depth but have no market-making desk, plus JIT/intent liquidity providers (Aqua0, 1inch Aqua makers)

**Why Web3:** the capital, venues and counterparties are all on-chain. Delegating *bounded* authority over self-custodied capital needs on-chain enforcement: vault limits, revocable signers and network-scheduled protective calls. A decision trail spanning several chains is only credible if it is consensus-ordered and publicly checkable.

---

## 2. Solution Overview

MakerMind is a desk of AI agents that makes markets under an owner-defined **mandate**: a goal, allowed venues, capital and concentration limits, the largest single action, and what needs the owner's approval. The owner can also write rules in plain language ("keep a minimum of 10% in SaucerSwap at all times") and chat with the desk at any time to change goals, tighten limits or ask for a move. For every decision the desk compares each feasible action *against simply holding the same inventory*, then executes the best one that passes the risk checks. "Do nothing" and "withdraw" are always options.

> **Decision value = E[terminal wealth − hold wealth] − risk penalty − uncertainty penalty**

| Role | Kind | Authority |
|---|---|---|
| **Analyst** | AI models, with an HCS-14 identity and a capped x402 data budget | Reads prices, pool state and outside references; buys missing data; **proposes** an action. Three models (Jev, Luna Decision, Gemini Decision) look at the scored options independently. If they split, the desk escalates to the owner instead of acting. |
| **Quant engine** | Deterministic code | Concentrated-liquidity maths with an LVR estimate, and the cost of each SaucerSwap route (swap on the pool, take from the order book, rest an order); **scores every option** against holding |
| **Risk Officer** | Hard-coded rules, plus a separately prompted model review, with its own HCS-14 identity | Checks the proposal against the mandate and the state of the market; **approves, vetoes or escalates** to the owner. A model cannot overrule the fixed rules. |
| **Executor** | Restricted signer with its own HCS-14 identity | Carries out **only approved** terms through `MandateVault`; reconciles the result against the chain. *The models never sign transactions.* |

The Analyst and Risk Officer **talk to each other on-chain over an HCS-10 connection topic**, so the coordination itself is consensus-ordered. Every proposal, veto, approval and receipt is also recorded on the mandate's **HCS audit topic**, including actions on Robinhood Chain. Hedera is the desk's control plane, not just one venue.

**Headline demo: two backtests on real data and one desk running live.** The full specification is in [docs/DEMO.md](docs/DEMO.md).

| Run | What it shows |
|---|---|
| **Backtest 1: the USDC depeg, March 2023** | A pre-emptive exit and a hedge. The desk is out more than five hours before the pool price breaks, on warnings that were public at the time. |
| **Backtest 2: the HIMS stock-token squeeze, August 2026** | Range resizing, moving liquidity to the pool where the trading went, and refusing to chase the price. A rule-based rebalancer bought near the top. |
| **Live desk on three testnets** | A new owner names a desk, sets capital, venues, a goal and rules, and funds a browser wallet with test tokens. Three real positions open: SaucerSwap on Hedera, Uniswap v4 on Robinhood Chain and Uniswap v3 on Sepolia. The desk then moves liquidity between them on a chat request, pulls liquidity on a paid volatility forecast, and hedges after a large sell. |

One dashboard shows all three: the agents as a graph that lights up when one acts, each x402 payment as it happens, the liquidity in each venue, the chat with the desk, and a summary box after each run that says what the desk did and links the transactions. Backtests use recorded market data and simulated positions. The live desk uses a live price and test tokens; the forecast and the large sell are injected from the screen, and the desk labels whether it is showing verified testnet data or a simulation.

### Track alignment

| Bounty item | How MakerMind meets it |
|---|---|
| ✅ Agent decides **and executes** a DeFi action on Hedera | Agent-selected liquidity reductions of **SaucerSwap V2** positions through `MandateVault` on Hedera testnet (positions #493 and #495, with receipts), and a spot hedge. Post-only orders on the **SaucerSwap V3 order book** are scored against the pool; the testnet order is pending because the testnet API returned 503 ([#27](https://github.com/r0bops/MakerMind/issues/27)) [S10, S11] |
| ✅ Public repo with README (setup, architecture, decision logic) | README covers the five checks behind every decision, agent roles, the Hedera services used with code links, two recorded decisions (HOLD and ESCALATE), and backtest results |
| ✅ Demo video | Under 4 minutes (ETHGlobal's upload limit; the bounty itself allows up to 5): onboarding, a chat-driven move across chains, a paid forecast, a hedge, and the two backtests (§10) |
| 💡 Bounty ideas matched | **Treasury agent** (large moves executed only after the owner signs the exact terms), **Order manager** (pool or order book chosen per action; scored, testnet order pending), **Smart DCA**-style sizing by volatility |
| ⭐ Reacts to live data | A volatility forecast, expected loss to arbitrageurs against fees, market mood, imbalance on a leading venue, outside reference prices and live pool prices. It acts on warnings **before** the price moves, and it holds when the price cannot be trusted. |
| ⭐ Guardrails | Vault limits, Risk Officer veto, **owner approval of the exact terms** (position, amount, minimum received, deadline), an optional standing mandate, and a **HIP-1215 heartbeat that locks the vault to withdraw-only if the agent goes silent** [S12] |
| ⭐ HCS audit trail | Signed decision records with the proposal, scores, verdict and receipt on one topic. Public on testnet. For mainnet the record is encrypted with the owner's key and only a signed commitment is published. |
| ⭐ Multiple agents coordinating | Analyst ↔ Risk Officer over **HCS-10**, each signing from its own account; the Executor is bound by the verdict [S13] |
| ⭐ Pays for its own data via x402 | The Analyst pays the signal service per reading in HBAR with `@x402/hedera` on `hedera:testnet`, inside a daily budget; two recorded purchases have receipts [S14] |
| ⭐ On-chain agent identity | **HCS-14 UAIDs** linked to **HCS-11 profiles** for the Analyst, Risk Officer and Executor, each verifiable with no keys [S15]. ERC-8004 is not used. |

**Uniswap Foundation · Build with Uniswap** (added during the build)

| Requirement | How MakerMind meets it |
|---|---|
| Working Uniswap integration | A funded **Uniswap v4** TSLA/USDG position on Robinhood Chain testnet (mint, read, reconcile, v4 quoter) and a funded **Uniswap v3** WETH/USDC position on Sepolia. New owners open their own v4 and v3 positions during onboarding. |
| Uniswap APIs and SDKs | The Trading API gives a live executable quote as a cross-check beside each decision; the v4 planner and v3 SDK build and value position calls |
| Code and contracts linked | README, "How we use Uniswap" |
| `FEEDBACK.md` and the feedback form | [FEEDBACK.md](FEEDBACK.md) is in the repo and linked from the form |

### Key features (MVP)

Each item says what shipped. "Not built" means the plan changed.

1. **`MandateVault` on Hedera.** Holds the position and tokens. Approvals are exact (position, amount, minimum received, deadline) and work once. The newer contract adds a standing mandate (size, fee cap, daily count, expiry). Revoke, owner-only withdrawal, and a self-scheduled heartbeat check that locks the vault to withdraw-only. *Shipped, with testnet receipts.* *Why:* trustworthy delegation is the product.
2. **Multi-agent decision loop with a quant core, ending in a real SaucerSwap V2 action.** Five checks in order: can the price be trusted, what are the options, do the models agree, is it inside the limits, has the owner allowed it. *Shipped.* *Why:* this is the "smart agent" being judged; the quant core is our edge.
3. **HCS audit ledger, HCS-10 coordination and HCS-14 identities**, with a dashboard that reads the decisions and receipts from the Mirror Node. *Shipped.* *Why:* lets judges see the agent's reasoning, not just its result.
4. **Human approval and dead-man's switch.** Moves outside the standing mandate need the owner to sign the exact terms on the vault (`approveReduction`). The vault schedules `checkHeartbeat()` on itself via HIP-1215. *Shipped. The plan was a ScheduleCreate signed in HashPack; the vault approval replaced it because it binds the terms on-chain with no extra transaction type.* *Why:* novel use of Hedera, and the safety LPs asked for.
5. **Two venues on three chains:** SaucerSwap V2 on Hedera, Uniswap v4 on Robinhood Chain testnet (TSLA/USDG) and Uniswap v3 on Sepolia, each with a funded position. Test tokens move between owner-controlled bridge vaults over LayerZero V2; all six routes delivered on 6 December. The SaucerSwap V3 order book is scored as a route and the testnet order is pending. 1inch Aqua `ship`/`dock` runs on a Robinhood Chain fork. *Why:* "capital stuck in one place" is a top interview pain point.
6. **x402 data purchase.** The Analyst buys a reading (volatility forecast, depeg warning, flow imbalance) from the signal service per call, inside a daily budget, and the payment receipt goes in the decision record. *Shipped.* *Why:* shows the agent deciding whether evidence is worth paying for.
7. **Public shadow report.** Anyone enters a limit and the action they would take, and sees MakerMind vs their strategy vs holding at `/shadow-report`. *Shipped as a page that computes in the browser. Not built: the HCS attestation and "claim your report" account creation. No outside LP has run one yet.* *Why:* turns "smart" into numbers and brings new users to Hedera.
8. **Guided onboarding.** Name the desk → capital → asset → venues → goal → your own rules in plain language → meet the agents → review → fund a wallet. The wallet is created in the browser, a faucet sends test tokens, and three real positions open. *Shipped. The plan was HashPack or an EVM wallet with a preset mandate; HashPack is still used for the vault owner's controls.* *Why:* low-friction UX for LPs who aren't quants.
9. **Measured network usage.** A script counts the desk's transactions from the Mirror Node ([docs/USAGE_METRICS.md](docs/USAGE_METRICS.md)). *Not built: the live counter on the dashboard and the soak run.* *Why:* the Success score is backed by measured numbers.
10. **Chat with the desk** (added during the build). The owner types a request such as "move 5 percent of my tokens from SaucerSwap to Uniswap"; the agents propose it, check it against the rules and carry it out across chains. *Shipped.*
11. **Private decision records for mainnet** (added during the build). The record is encrypted with the owner's key and Hedera holds a signed commitment, so the record stays verifiable without exposing the strategy. *Tested with signed fixtures; a live mainnet publication is pending.*
12. **Scaffold HBAR template** (planned as P1). `npx scaffold-hbar --template r0bops/MakerMind` gives a working desk with browser setup for your own accounts and agents. *Shipped; the install-and-run check passes in CI.*

### Non-goals (for these 72 hours)

- **Mainnet scope.** The team operates a funded Hedera pilot owner and reads live WETH/USDC markets on Hedera and Ethereum. Owner-wallet swaps have public receipts. Paper decisions use a snapshot of that inventory. Third-party mandates and a funded two-venue rebalance are separate milestones. [Mainnet evidence](README.md#mainnet-pilot-and-simulation) · [Operator guide](docs/MAINNET_OPERATOR.md)
- ❌ A production Aqua0 v4 hook. We ship the **policy API interface** (signed allocation limit, price bounds, expiry or decline) and a mock consumer.
- ❌ Bridging on mainnet, or bridging third-party tokens. In scope: moving our own test tokens between the owner's vaults on three testnets with LayerZero
- ❌ CoW solver and 1inch Fusion resolver integrations (roadmap)
- ❌ Fully calibrated models. MVP parameters are documented assumptions plus one backtest.
- ❌ Multi-user SaaS, auth, billing
- ❌ Upstreaming the scaffold-hbar template. The template itself shipped (feature 12); contributing it to the third-party list comes after the hackathon.

---

## 3. Hedera Integration Architecture

### Network services used

| Service | Purpose | Why this service? |
|---|---|---|
| **HCS** | (a) **Audit topic** per mandate, writable only by agent keys. Message types: `PROPOSAL`, `ALTERNATIVES`, `RISK_VERDICT`, `OWNER_APPROVAL_REQ`, `EXEC_RECEIPT`, `HEARTBEAT`, `X402_RECEIPT`, `XCHAIN_RECEIPT`. Each is compact JSON `{v, agent_uaid, mandate_v, nonce, expiry, action, inputs_hash, alts, reason, tx_ref, sig}` under 1 KB; full evidence goes to HCS-1/IPFS by hash. (b) **HCS-10 connection topic** between Analyst and Risk Officer. | Consensus ordering and timestamps for actions on **two chains** at $0.0008 per message [S17]; readable by anyone through the Mirror Node |
| **HCS-10 / HCS-11 / HCS-14** (Hashgraph Online standards) | Each agent created with `HCS10Client.createAgent` → HCS-11 profile with a `uaid` field; UAIDs from `HCS14Client.createUaid` [S13, S15] | Coordination and identity live on-chain; each decision traces to an accountable agent |
| **Scheduled transactions: HIP-1215 system contract (`0x16b`)** | `MandateVault` calls `scheduleCall(address(this), …)` to run `checkHeartbeat()` every N minutes, and each run reschedules the next. If the latest heartbeat is stale, the vault goes **withdraw-only**. [S12] | A kill switch enforced by the network, **independent of our servers**. HIP-1215 is Final (v0.68); mainnet is at v0.79. |
| **Scheduled transactions: ScheduleCreate / ScheduleSign (HIP-755)** | *Planned, not built.* The plan was to wrap large moves in a `ScheduleCreate` that the owner signs in HashPack. The build uses an exact approval on the vault instead: the owner signs `approveReduction` for one position, amount, minimum and deadline [S18] | Kept here as a roadmap option for owners who want the network to hold the pending action |
| **Smart contracts (EVM)** | `MandateVault` holds the SaucerSwap V2 position and tokens and enforces exact approvals, the standing mandate and owner-only withdrawal. `BridgeTransferVault` holds tokens in transit between chains. | Bounded authority: even a compromised agent can't take funds or exceed limits |
| **HTS** | Team-issued test tokens: the stablecoin pair `mmrUSDC`/`mmrUSD` (pool `0.0.11721059`), a mock stock token, and the test tokens the onboarding faucet sends. The vault associates the tokens and the LP NFT through the HTS system contract. | Matches how SaucerSwap and SODAX assets work on Hedera |
| **Mirror Node** | Decision timeline, balances, positions, exchange rate (for the V2 mint fee) | Rebuilds the full history from public data |
| **Hedera Agent Kit JS v4.2** | *Not used.* The runtime uses the Hiero SDK and a custom HCS-10 client. The plan was the Agent Kit's AUTONOMOUS and RETURN_BYTES modes [S19] | A plugin remains a possible contribution after the hackathon |

### Authority and custody invariants

These hold on every venue. A feature that can't meet them is cut, not weakened.

1. **Owner-recoverable custody.** LP position NFTs are held only by `MandateVault`. The executor account never owns a position. If a vault mint fails, the transaction reverts and the funds stay in the vault.
2. **Owner exit without the agent.** The owner can revoke the executor and withdraw with every agent and server offline, and even if a scheduled heartbeat check is missed.
3. **Approval is bound to the exact action.** An owner approval covers one action hash (venue, position, size, recipient, expiry). A different size or destination, or an expired action, needs a new approval.
4. **One exposure budget.** Positions, open orders and exercisable quotes on all venues draw on the same mandate. Capacity is reserved before signing and released when an order is cancelled or filled. *As built this is an application control in PostgreSQL, tested with fixtures; each venue's contract still enforces its own approved terms ([docs/EXPOSURE_BUDGET.md](docs/EXPOSURE_BUDGET.md)).*
5. **An HCS record is a commitment, not a settlement.** A receipt for another chain links to the finalized destination transaction and is reconciled against the resulting balances.
6. **Bridged funds stay the owner's.** Tokens bridge only between the owner's own vaults, to destinations fixed in the mandate. Funds in transit count against the exposure budget until they arrive, and the desk never depends on a bridge to exit a position.
7. **Invalid price, no new risk.** If the mark fails the validity rules in [docs/DECISIONS.md](docs/DECISIONS.md), the desk may only hold or reduce.

### Venues: the plan and what was built

| Venue | Testnet reality | Plan | Built |
|---|---|---|---|
| **SaucerSwap V2** (concentrated liquidity, Hedera) | ✅ Deployed on testnet: Factory `0.0.1197038`, NonfungiblePositionManager `0.0.1308184`, SwapRouter `0.0.1414040`, QuoterV2 `0.0.1390002`, WHBAR wrapper contract `0.0.15057` (the WHBAR HTS token is `0.0.15058`), LP NFT collection `0.0.1310436` [S10] | Create our own `tSTOCK`/USDC pool and seed it, so the demo doesn't depend on outside liquidity. The agent manages the position through the vault. | **Yes.** Our own seeded pool, positions held by the vault, reductions #493 and #495 settled, a spot hedge, and a position opened for each new owner |
| **SaucerSwap V3** (order book, Hedera) | ✅ Testnet API `testnet-orderbook-api.saucerswap.finance`; wallet-challenge login → JWT; EIP-712 signed orders (ED25519 or ECDSA); WebSocket feeds [S11] | Order-manager adapter: inventory-skewed Avellaneda–Stoikov quotes; place, replace and cancel post-only orders. The agent decides whether quoting beats the AMM position. | **Partly.** The route scorer compares the pool, taking from the book and resting an order. The post-only order adapter is written; the testnet order is pending because the API returned 503 |
| **Uniswap on Robinhood Chain** | ✅ Uniswap **v4** is deployed on testnet (chain 46630): PoolManager `0x8366a39CC670B4001A1121B8F6A443A643e40951`, PositionManager `0x58daec3116aae6D93017bAAea7749052E8a04fA7`. On Robinhood Chain the Trading API covers mainnet only. Mainnet stock-token pools trade around the clock [S20]. | On testnet: call the contracts directly, or deploy v3 ourselves if v4 isn't there. On mainnet: **read-only**, as the live reference price for the stock token. | **Yes, on v4.** Funded TSLA/USDG position (NFT `1103185`), size-specific quotes from the v4 quoter, and a position for each new owner. Mainnet TSLA/USDG is quoted through the Trading API as a cross-check. No self-deployed v3 was needed. |
| **Uniswap v3 on Sepolia** | ✅ Uniswap's own deployment; supported by the Trading API [S31] | Third venue for the live desk, and hedge swaps through the Trading API | **Yes.** Funded WETH/USDC position (NFT `235356`) and a position for each new owner. The hedge in the demo is a swap on the pool; the Trading API is used for quotes |
| **Bridge between the three** | ✅ LayerZero V2 has endpoints and defaults on Hedera testnet, Sepolia and Robinhood Chain testnet [S32]. Relayer liveness on the Robinhood side *(verify with a smoke test)*. | Our test tokens as omnichain tokens on all three. Fallback: our own relayer, then Axelar. | **Yes.** Owner-controlled bridge vaults; a test token crossed all six routes on 6 December, each approved by the owner and sent by a restricted executor, delivered in 44 to 135 seconds. No fallback was needed |
| **1inch Aqua** | ⚠️ Mainnet only (launched 28 July 2026 on 13 chains including Robinhood Chain; Aqua `0x1111113ccf1426a8e30e2bff5e005d929bf6a90a`) [S22] | On an Anvil fork of Robinhood Chain mainnet, the agent `ship()`s an XYCSwap strategy from approved inventory and `dock()`s or re-ships it when its view changes. This shows one balance backing several strategies. | **Yes, on a fork.** The policy signs a chain- and contract-bound fill, and a custom Aqua app ships, settles and docks mock tokens |
| **Aqua0** | Design partner (named) | JIT policy API: returns a signed `{allocation_limit, price_bounds, expiry}` or a decline; mock consumer; also sold over x402 | **Interface only.** Local policy API with a mock consumer ([docs/JIT_POLICY.md](docs/JIT_POLICY.md)). Not sold over x402 and not a deployed partner integration |

### Ecosystem integrations

| Partner / platform | Integration type | Value added |
|---|---|---|
| **SaucerSwap V2 + V3** | LP position management and order-book quoting | Supplies the market makers SaucerSwap publicly said it lacks [S3] |
| **HashPack** | Vault owner's wallet over WalletConnect: sign exact approvals, re-arm the heartbeat, revoke or withdraw | Hedera's main wallet, and since October it also offers tokenized stocks [S7] |
| **HashScan** | Every action and HCS message links out | Judges can verify everything |
| **x402 facilitators** | The x402 testnet facilitator settled both recorded purchases and paid their network fees; Blocky402 and Launa were the planned fallbacks [S14] | Real agent payments on Hedera |
| **Hashgraph Online standards** | HCS-10, HCS-11, HCS-14, through a custom client | Uses the ecosystem's own standards for agents |
| **Uniswap (Robinhood Chain and Ethereum)**, **LayerZero V2**, **1inch Aqua**, **Aqua0** | Venue adapters, the bridge between chains, and the protocol policy API | Brings users from other chains under a Hedera control plane |

### Architecture diagram

```
                 ┌────────────────────────┐            ┌───────────────────────────┐
                 │  Market intelligence   │            │          Owner            │
                 │ pool prices · outside  │            │ goal, rules, chat, exact  │
                 │ references · x402 data │            │ approvals, standing mandate│
                 └───────────┬────────────┘            └─────────────┬─────────────┘
                             ▼                                       ▼
┌────────────────┐   ┌──────────────────┐  HCS-10 topic  ┌──────────────────┐   ┌─────────────────┐
│ Analyst        │──▶│ Quant engine     │──proposal────▶ │ Risk Officer     │──▶│ Executor        │
│ three models   │   │ LVR · routes     │◀──veto/approve─│ fixed rules +    │   │ restricted key  │
│ HCS-14 · x402  │   │ vs-hold ranking  │                │ model review     │   │ HCS-14          │
└───────┬────────┘   └──────────────────┘                └────────┬─────────┘   └──┬──────┬──────┬┘
        │                                                         │                │      │      │
        ▼                                                         ▼                ▼      ▼      ▼
┌──────────────────────────────────────────┐  ┌────────────────────────┐  ┌────────┐ ┌──────────┐ ┌──────────┐
│ HCS decision record (signed)             │  │ Execution controls     │  │SaucerSw│ │Uniswap v4│ │Uniswap v3│
│ proposal · scores · verdict · approval · │  │ shared exposure budget │  │V2 via  │ │Robinhood │ │Ethereum  │
│ receipt. Public on testnet; encrypted    │  │ exact vault approvals  │  │Mandate-│ │Chain     │ │Sepolia   │
│ with a signed commitment on mainnet      │  ├────────────────────────┤  │Vault   │ │          │ │          │
└──────────────────┬───────────────────────┘  │ HIP-1215 self-scheduled│  └────────┘ └──────────┘ └──────────┘
                   │                          │ checkHeartbeat() → lock│     LayerZero V2 links the owner's
                   ▼                          └────────────────────────┘     bridge vaults on all three chains
        Mirror Node → Dashboard (agent graph, chat, liquidity per venue, summaries, HashScan links)
```

---

## 4. Hedera Network Impact

MakerMind brings **capital, accounts and steady traffic** to Hedera. Each mechanism below is built into the product, and we will measure all of them during the hackathon instead of only projecting them.

### 4.1 Mechanisms that drive accounts and transactions

| # | Mechanism | Accounts | Transactions | Audience |
|---|---|---|---|---|
| 1 | **Every mandate is an agent team.** Owner + Analyst + Risk Officer + Executor + x402 wallet, each with an HCS-11 profile and HCS-10 inbound/outbound topics | **5 accounts** + ~7 topics per mandate | ~1,500 a day, every day, whether or not the owner logs in | LPs |
| 2 | **LPs on other chains are onboarded to Hedera automatically.** A Robinhood Chain or Uniswap LP connects an EVM wallet; MakerMind funds its EVM address on Hedera, which creates a Hedera account automatically (HIP-583 auto account creation). Their control plane, approvals and audit trail then live on Hedera. | +1 Hedera account per user from another chain | Approvals, ScheduleSign, audit | **New to Hedera:** Uniswap and Robinhood Chain LPs |
| 3 | **Free public shadow report.** Anyone enters a SaucerSwap position or EVM LP position and gets "MakerMind vs your strategy vs holding". Each report is published as a signed attestation on a public HCS topic, and a "claim your report" button creates a Hedera account. | Leads → accounts | 1–2 HCS messages per report | All LPs, as the top of the funnel |
| 4 | **Intelligence sold over x402.** Other agents and protocols (Aqua0's JIT policy, CoW and 1inch solvers) pay per decision on Hedera, and each policy is logged on HCS. | 1+ account per integrating agent | Payment + HCS log per call | Agent builders, protocols on other chains |
| 5 | **Open-source scaffold-hbar community template.** Once the `template.json` ships (P1), anyone can run `npx scaffold-hbar@latest --template r0bops/MakerMind`; every fork launches its own agent team (accounts, HCS-10 topics, HIP-1215 schedules) [S28] | ~4 accounts per fork | Same per-mandate profile | Hedera and EVM developers |
| 6 | **Public market-making feed.** The mandates' HCS topics (actions, vetoes, regime calls) are public, so other agents and LPs can follow them, much as people follow traders. | — | Mirror Node reads, which bring people to Hedera | Traders, researchers, media |

**As built:** the hosted demo runs every desk on one shared agent team (Analyst, Risk Officer, Executor), so mechanism 1 is the design for production, not what the testnet numbers reflect. Mechanism 2 shipped differently: onboarding creates a browser wallet and funds it with test tokens. In mechanism 3 the report page shipped without the HCS attestation or account claim. In mechanism 4 the Analyst buys data over x402, and the policy API runs locally and is not yet sold. Mechanism 5 shipped.

### 4.2 TVL: the metric that matters most to Hedera DeFi
SaucerSwap's TVL is **about $17.0M** and Hedera's total DeFi TVL is **about $19.2M** [S23]. Our target LPs each deploy **$100k to a few million dollars**:
- **One $1M mandate** with 25% allocated to SaucerSwap adds about **+1.5%** to SaucerSwap's TVL. With 100% allocated, it adds about **+6%**.
- Market makers also add **depth that produces fills**, which SaucerSwap's own RFC found missing [S3]. Better depth attracts more trading flow, which brings more fees and more LPs.

### 4.3 Measured team usage and original soak targets
From 00:35:38 to 00:38:24 UTC on 4 December 2026, the team replayer made 15 swaps on Hedera testnet pool `0.0.11721059`. This window includes one team account, zero external depositors and 89.673860 mmrUSDC of gross pool movement. Discovery interviews measure interest separately. Independent activity outside the measured window is unmeasured. [Counting rules and Mirror Node query](docs/USAGE_METRICS.md#measured-test-pool)

Through 07:45 UTC on 6 December, the four desk topics, four #493 position operations and two x402 purchases account for 31 observed testnet transactions. [Transaction breakdown and scope](docs/USAGE_METRICS.md#measured-desk-transactions)

The original soak targets below are planning estimates. The soak run did not happen, so the two measured windows above are the only observed numbers.

| Metric | Original target | Measurement method |
|---|---|---|
| Hedera accounts created by MakerMind | ~15 team-operated (3 mandates × 5); pilot LPs' shadow-report accounts counted separately | Mirror Node `/accounts` for accounts our operator created |
| HCS messages (audit + HCS-10) | ~5,000 | Mirror Node `/topics/{id}/messages` |
| Total Hedera transactions | ~6,500+ | Mirror Node transactions by our accounts |
| HIP-1215 scheduled executions | ~400 | Schedule records |
| x402 payments settled | ~100 | Facilitator and Mirror Node |
| Shadow reports published | 5–10 | Public HCS topic |

### 4.4 Twelve-month projection (assumptions shown)

| Driver | Base | Target | Stretch |
|---|---|---|---|
| Active mandates | 50 | 200 | 500 |
| Average mandate size / share deployed on Hedera venues | $1M / 25% | $1M / 25% | $1M / 35% |
| **TVL added to Hedera DeFi** | **$12.5M** (~0.7× today's SaucerSwap TVL) | **$50M** (~3×) | **$175M** (~10×) |
| Template forks running agents | 20 | 50 | 150 |
| Protocols / agents paying for the API | 2 | 5 | 15 |
| **Accounts created** (5 per mandate + 4 per fork + LPs from other chains + shadow-report users) | ~600 | ~2,000 | ~5,500 |
| **Monthly active accounts** (agent accounts transact daily) | ~400 | ~1,500 | ~4,000 |
| **Transactions a day** (~1,500 per mandate or fork + API calls) | ~100k | ~400k | ~1M+ |
| **Sustained TPS** | ~1.2 | ~4.6 | ~12 |

Assumptions: one decision cycle every 5 minutes (faster during volatility); about 4 HCS messages per cycle (2 audit + 2 HCS-10) plus heartbeats and executions. Only the tokenized-stock and forex-stablecoin share of mandates is assumed to sit on Hedera; the rest is on Robinhood Chain, but its control-plane traffic stays on Hedera.

### 4.5 Audience exposure
- **Tokenized-stock LPs and traders** on Robinhood Chain and Uniswap: a $3.86B market with 5.08M holders [S8]. We bring them to Hedera through mechanism #2, not just Hedera's existing users.
- **Forex-stablecoin LPs**: our 17 interviewees and their networks.
- **Uniswap, 1inch Aqua and Aqua0 developers**, through venue adapters, the API and FEEDBACK.md.
- **Agentic-finance builders**: HCS-10, HCS-14 and x402 shown working together in one production-shaped system, with the template as the way in.
- **SaucerSwap's market-maker programme**: a public forum post offering MakerMind for its under-filled markets [S3].

---

## 5. Innovation & Differentiation

### Ecosystem gap
Hedera has venues (SaucerSwap V1, V2 and the V3 order book), wallets and agent tooling, but **no live market-making intelligence**. The closest Hedera projects are rule-based ICHI vaults on SaucerSwap and Yieldera, an AI LP manager still at hackathon stage [S24]. SaucerSwap's zero-fill RFC is public evidence of the gap.

### Competitive landscape

| Competitor | What it does | MakerMind's difference |
|---|---|---|
| **CircuitAI** (launched 12 Nov 2026) | AI LP agent for Uniswap stock-token pools on Robinhood Chain [S25] | Single venue and single mechanism. MakerMind picks *between* mechanisms (AMM range, order-book quotes, Aqua strategy, or holding), runs a separate risk agent with veto power, enforces limits on-chain, and records an audit trail on HCS. |
| **Arrakis** (~$48M TVL), **Gamma**, **Bunni** (~$0.25M TVL after an $8.4M exploit) [S26] | Rule-based liquidity managers | Fixed strategies with no "better than holding?" test and no reasoning about events. Bunni shows why on-chain limits matter. |
| **Yieldera**, **ICHI** on Hedera | AI or rule-based LP vaults for SaucerSwap | MakerMind adds order-book quoting, multiple venues, a hold benchmark and network-enforced guardrails |
| **LP Agent** (Solana), Uniswap AI "Skills" (liquidity planner) | Assistants or single-chain bots | Advise only, or single venue; no risk mandate |
| **Professional desks** (Wintermute, GSR…) | Closed, institutional | MakerMind is democratised and plug-and-play |

### Novel Hedera usage
1. **A network-enforced kill switch for an AI.** The vault schedules its own heartbeat check through HIP-1215, so it doesn't rely on us running a keeper. If the agent goes silent, the vault goes withdraw-only.
2. **HCS as the control plane for other chains.** Actions on Robinhood Chain and Ethereum (Uniswap) are proposed, risk-approved and recorded on Hedera.
3. **Agents debating on-chain.** The Analyst ↔ Risk Officer exchange runs over HCS-10, so vetoes are first-class, ordered, public events.
4. **The audit trail records alternatives, not just actions.** Each record includes the options the agent rejected and their scores against holding.
5. **Paid intelligence in both directions.** The Analyst *buys* data via x402 (shipped). MakerMind *selling* its JIT/pricing policy via x402 to protocol agents such as Aqua0's is designed, with the policy API running locally.
6. **A record that is verifiable and private.** On mainnet the decision record is encrypted with the owner's key and Hedera holds a signed commitment, so an owner can disclose one decision to an auditor without publishing the strategy.

---

## 6. Feasibility & Business Model

### Technical feasibility
- **Hedera services required:** HCS, HCS-10/11/14, HIP-1215 and HIP-755 scheduling, smart contracts, HTS, Mirror Node, the Hiero JavaScript SDK, `@x402/hedera`.
- **Every core piece ran on testnet:** SaucerSwap V2 through the vault, x402 on `hedera:testnet`, the HIP-1215 heartbeat (executed schedule `0.0.11721084`), Uniswap v4 on Robinhood Chain, Uniswap v3 on Sepolia, and LayerZero V2 between all three. The SaucerSwap V3 order-book API was unavailable on testnet during the build.
- **Team:** quantitative risk and model design (Adrija: Fullmetal Finance founder, physics/biophysics research, four DeFi hackathon wins); contracts and full-stack engineering (Roberto: several hackathon wins). AI coding agents handle boilerplate.
- **Domain access:** 17 LP interviews, 2 protocol partners, direct conversations with Uniswap, Robinhood Chain, 1inch Aqua and SaucerSwap.

| Risk | Mitigation (from research) |
|---|---|
| SaucerSwap V2 mint fails inside the vault: mint fee (in tinycents → convert with the Mirror Node exchange rate and send as value, using a `refundETH` multicall), LP NFT and token association, HTS allowances | Pre-flight checks for each; 900k+ gas; associate first. A failed mint reverts and leaves the funds in the vault. **The executor never holds the position NFT**: an executor-owned position would survive revocation of its vault permission. If vault minting can't be made to work in time, demo a restricted action on vault-held inventory and narrow the custody claim. [S10] |
| Testnet pools are thin | Create and seed our own `tSTOCK`/USDC pool in hour 0 |
| HIP-1215 quirks: a scheduled second is full (`SCHEDULE_EXPIRY_IS_BUSY`), gas, and the precompile **doesn't run in local Hardhat** | Probe `hasScheduleCapacity`; fund the vault with HBAR; test on testnet only; fallback is a public `checkHeartbeat()` called by a keeper [S12] |
| HashPack may not display the inner transaction of a ScheduleSign | Show the decoded transaction in our UI; fallback is the HIP-755 `signSchedule()` facade |
| x402 facilitator outage | Switch between x402.org, Blocky402 and Launa; price in HBAR (`0.0.0`) to avoid token association [S14] |
| Hashgraph Online SDK APIs drift between versions | Pin versions; fallback is plain HCS topics carrying HCS-10-shaped JSON |
| No Uniswap or Aqua on Robinhood Chain testnet | Outcome: Uniswap v4 is deployed on testnet and is used directly; Aqua runs on an Anvil fork of mainnet; the README says so |
| Mirror Node lags by a few seconds | Poll rather than block; the demo replay mode uses recorded data |

### Business model (Lean Canvas)

| Element | Description |
|---|---|
| **Problem** | 1) Fixed-rule LP strategies lose to arbitrageurs: v3 LPs were $60.8M worse off than holding [S1]. 2) Independent LPs and protocols lack desk-grade models and staff. 3) Capital stuck on one venue lowers returns and protocol capital efficiency. |
| **Solution** | 1) Mandate-bound autonomous market-making desk. 2) Quant engine with a hold benchmark, plus a Risk Officer that can veto. 3) One engine across AMM, order-book and shared-liquidity venues on several chains. |
| **Key metrics** | Assets under mandate (AUM); net PnL vs hold; LVR avoided; veto rate; API decisions sold; churn; Hedera MAA and transactions |
| **Unique value proposition** | *A quant market-making desk for LPs who can't afford one: it decides where, when, how much and at what price, within your limits, with every decision recorded on Hedera.* |
| **Unfair advantage** | Quant and risk expertise (Fullmetal Finance); calibration data from design partners (Aqua0 plus a confidential protocol); insight from 17 LP interviews; relationships with four venues |
| **Channels** | Interviewed LP network; protocol partners; SaucerSwap's market-maker programme and governance forum; HashPack's stock-token users; open-source scaffold-hbar template; x402 agent marketplace |
| **Customer segments** | Independent LPs ($100k to a few million dollars); bootstrapped protocols and treasuries (e.g. DOVU-style delegated-inventory arrangements [S3]); JIT/intent providers |
| **Cost structure** | LLM inference, data (x402), Hedera and EVM fees (HCS at $0.0008 per message [S17]), infrastructure, calibration time, security audits |
| **Revenue streams** | 1) **LP desk:** 0.5–1% of AUM a year, or a performance share **above holding** only. 2) **Intelligence API:** per-decision x402 payments or a monthly licence for protocols and solvers. 3) **Treasury market-making** retainers. |

**Bottom-up check:** 200 LPs × $1M average = $200M AUM × 1% = **$2M ARR** before API revenue.
**Market context:** $3.21T annual DEX volume [S27]; Uniswap TVL $2.76B [S27]; tokenized stocks $3.86B [S8].

---

## 7. Execution Plan

> **Plan and outcome.** This section is the plan as written on 3–4 December, kept for the record of how the team worked. The "Outcome" column in the scope table and the notes marked *As built* were added on 6 December. Hours and gates were not re-estimated.

### Build foundation: scaffold-hbar and the Hedera harness

*As built:* the repo uses Next.js and Foundry and is itself published as a scaffold-hbar template. `MandateVault` is a standalone contract with its own HIP-1215 scheduling; it does not extend the template's `ScheduledVault`. The Hedera harness recipes and the custom Agent Kit plugin were not built: acceptance is covered by Playwright suites, PostgreSQL integration tests, Foundry tests and two GitHub workflows (verification and the scaffold-hbar smoke test).

We start from Hedera's own tooling rather than an empty repo. This saves about 8 hours of setup and puts the time into the quant engine and the agents.

| Tool | How MakerMind uses it | Saves / adds |
|---|---|---|
| **scaffold-hbar, `payments-scheduler` template** [S28] | The base repo: Next.js (RainbowKit/wagmi/viem) + Foundry + an HSS-scheduled `ScheduledVault` with pluggable strategies (DCA by default). **`MandateVault` extends `ScheduledVault`**, the DCA strategy is replaced by a SaucerSwap V2 liquidity strategy, and the existing self-scheduling becomes the HIP-1215 heartbeat. | ~6h on vault, scheduling and frontend wiring |
| **scaffold-hbar `x402-pay-per-use` template** | Pattern for the paid signal endpoint and the Analyst's x402 client | ~2h on x402 |
| **scaffold-hbar `hedera-demo` template** | HTS, HCS and Mirror Node patterns for the audit topic and dashboard reads | ~1h |
| **Hedera Skills** (installed by scaffold-hbar, plus `system-contracts`, `native-services-js`, `oracles`, `agent-kit-plugin`) [S29] | Gives the AI coding agents Hedera knowledge: HSS `0x16b` and HTS `0x167` system contracts, HCS and x402 with the JS SDK, Chainlink/Pyth feeds, and how to write Agent Kit plugins | Fewer wrong guesses by AI-written code |
| **Hedera harness** (`hedera-harness` plugin) [S30] | One **spec recipe** (`.harness/spec.yaml`) per P0 user journey, written with `/create-harness-spec`, audited with `/review-harness-spec`, checked with `check-spec.sh`, and run with `hedera-harness run --max-attempts 3`, using **Playwright smoke tests** | Adds automatic proof of the definition of done; repeatable checks before the demo |
| **Proposed custom Agent Kit plugin** (planned with the `agent-kit-plugin` skill) | `makermind-saucerswap-lp`: tools for minting, increasing, decreasing, collecting and burning V2 positions through the vault. The official SaucerSwap plugin only does swaps. | Another contribution to the ecosystem |

**One stack.** Contracts in Foundry and a Next.js app. Docker Compose runs the dashboard and PostgreSQL; the decision and executor workers run as separate commands. PostgreSQL holds working state (jobs, approvals, execution status) so a worker can restart safely; HCS holds the public record. [docs/TECH_STACK.md](docs/TECH_STACK.md) has the layer-by-layer view.

**Hour-0 setup**
```bash
npx scaffold-hbar@latest makermind --template payments-scheduler \
  --frontend nextjs-app --solidity-framework foundry --network testnet --package-manager yarn
# inside Claude Code
/plugin marketplace add hedera-dev/hedera-skills
/plugin install hedera-harness
/plugin install system-contracts
/plugin install native-services-js
/plugin install oracles
/plugin install agent-kit-plugin
```

**Harness recipes (one per P0 journey):** `onboard-under-2-min`, `agent-decision-veto-path`, `v2-execution-on-hashscan`, `owner-scheduled-approval`, `heartbeat-kill-switch`, `shadow-report-claim`.
**Timebox:** if the harness CLI (`run`/`doctor`) isn't working by hour 2, keep the recipes as specs and run the Playwright smoke tests directly.

**Template release:** add a `template.json` manifest (capabilities, defaults) so MakerMind loads as a third-party scaffold-hbar template. Contribute it via the create-scaffold-hbar `THIRD-PARTY-TEMPLATES.md` process after the hackathon.

### MVP scope (72 hours, about 144 person-hours available)

**The demo sets the priorities.** [docs/DEMO.md](docs/DEMO.md), section 10, gives the build order: the event stream, dashboard and backtest engine first; then the agents, the signals service and x402; then the live desk on SaucerSwap; then the second and third venues and bridging between them. The bridge smoke test runs in parallel from the start. Rows below that the demo doesn't use (scheduled owner approval, the heartbeat, the order-book adapter, 1inch Aqua, ERC-8004) are stretch work. The table predates the demo plan and its hours are not re-estimated.

| # | Feature | Priority | Effort | Owner | Hedera service | Outcome |
|---|---|---|---|---|---|---|
| 1 | Scaffold from `payments-scheduler` + install Hedera Skills and harness; testnet accounts, HTS `tSTOCK`, testnet USDC association, seeded SaucerSwap V2 pool, contract EVM addresses via the Mirror Node, audit topic with submit key | P0 | 3h | Roberto | HTS, HCS | Done, without the `payments-scheduler` base or the harness. Tokens are `mmrUSDC`/`mmrUSD` and a mock stock token |
| 2 | Agents created with HCS-10 `createAgent` → HCS-11 profile with HCS-14 UAID (×3) | P0 | 3h | Roberto | HCS-10/11/14 | Done with a custom client: three agents, each with an HCS-11 profile and HCS-14 UAID |
| 3 | `MandateVault` **extending the template's `ScheduledVault`**: allow-lists, caps, slippage, pause, revoke, exit; SaucerSwap V2 strategy wrapping mint (fee and `refundETH`), increase, decrease, collect, burn | P0 | 6h | Roberto | Contracts, HTS, HSS | Done as a standalone contract: exact approvals, standing mandate, revoke, withdraw-only. Reductions and withdrawals are settled on testnet |
| 4 | Quant engine v0: hold benchmark, concentrated-liquidity fee model, LVR estimate (σ² × marginal liquidity / 2 [S2]), risk and uncertainty penalties, ranking of {add, recentre, reduce, withdraw, hold} | P0 | 10h | Adrija | — | Done |
| 5 | Analyst and Risk Officer (LLM, structured output) over an HCS-10 connection topic; hard-rule checks; escalation | P0 | 6h | Adrija + Roberto | HCS-10 | Done. Three models vote; the Risk Officer is fixed rules plus a separate model review |
| 6 | Executor (Agent Kit AUTONOMOUS) using our custom `makermind-saucerswap-lp` Agent Kit plugin; reconciliation; compact signed audit records | P0 | 5h | Roberto | HCS, contracts | Done with the Hiero SDK; no Agent Kit plugin |
| 7 | Owner approval: ScheduleCreate(ContractExecute) → ScheduleSign in HashPack | P0 | 4h | Roberto | HIP-755 scheduling | Changed: exact approval on the vault (`approveReduction`) signed by the owner. No ScheduleCreate |
| 8 | Dashboard: mandate, exposure, decision timeline with rejected alternatives, PnL vs hold, HashScan links, pause button | P0 | 8h | Roberto (+AI) | Mirror Node | Done as the desk: agent graph, liquidity per venue, chat, summaries with explorer links |
| 9 | Demo scenario engine: live mode plus deterministic replay of the weekend shock | P0 | 3h | Adrija | — | Done: live desk plus the USDC depeg and HIMS replays (these replaced the weekend-shock script) |
| 10 | HIP-1215 self-scheduled `checkHeartbeat()` → withdraw-only (adapted from the template's existing HSS scheduling) | P1 | 2h | Roberto | HIP-1215 | Done; an executed schedule is on testnet |
| 11 | x402: paid signal endpoint (pattern from the `x402-pay-per-use` template; `@x402/hedera`, x402.org facilitator) and Analyst client; receipt on HCS | P1 | 3h | Roberto | x402, HCS | Done; two purchases with receipts, inside a budget |
| 12 | Uniswap v3 self-deployed on Robinhood Chain testnet, faucet stock-token pool, LP adapter, `XCHAIN_RECEIPT` to HCS | P1 | 6h | Roberto | HCS | Changed: Uniswap v4 was already deployed, so no self-deployment. Funded TSLA/USDG position; decisions recorded on HCS |
| 13 | SaucerSwap V3 order-manager adapter: auth, EIP-712 build/sign/save/cancel, Avellaneda–Stoikov quotes | P1 | 6h | Adrija + Roberto | — | Partly: route scoring and the order adapter are written; the testnet order is pending (API 503) |
| 14 | Backtest and **public shadow-report page**: MakerMind vs your strategy vs holding on historical pool data; signed attestation on a public HCS topic; "claim report" creates an account | **P0** | 6h | Adrija (+AI for UI) | HCS, Mirror Node | Partly: backtests and the report page are done. No HCS attestation or account claim. No outside LP yet |
| 15 | 1inch Aqua `ship`/`dock` on an Anvil fork; Aqua0 JIT policy API (also sold via x402) | P2 | 5h | Adrija | x402 | Done: Aqua fork run and the local policy API with a mock consumer. Not sold over x402 |
| 16 | ERC-8004 registration of each agent on Hedera testnet | P2 | 1h | Roberto | Contracts | Dropped. Identity is HCS-14 only |
| 17 | README, FEEDBACK.md, demo video, pitch | P0 | 6h | Both | — | Done |
| 18 | **Three-step onboarding:** connect wallet (HashPack, or an EVM wallet → Hedera account created automatically) → pick a mandate preset (Conservative / Balanced / Active, with editable limits) → deposit and activate. Under 2 minutes, no settings needed to start. | P0 | 4h | Roberto (+AI) | HTS, contracts, auto account creation | Changed: nine guided steps ending in a funded browser wallet and three real positions; rules in plain language |
| 19 | **Network-impact counter** (accounts, HCS messages, transactions, schedules, x402 payments from the Mirror Node) and a **soak run** starting with one V2 desk (other venues join as their gates pass) | P0 | 2h | Roberto | Mirror Node | Partly: a measurement script and two measured windows. No live counter or soak run |
| 20 | **Hedera harness recipes + Playwright smoke tests** for the 6 P0 journeys; run before every demo recording | P0 | 4h | Adrija (specs) + Roberto (wiring) | — | Changed: Playwright suites and CI, no harness recipes |
| 21 | `template.json` manifest so MakerMind loads via `npx scaffold-hbar@latest --template r0bops/MakerMind` | P1 | 1h | Roberto | — | Done, and extended with browser setup for your own accounts and agents |

**P0 total = 70h; P1 = 18h; P2 = 6h.** That is 94 task-hours. The nominal ceiling is 144 person-hours (two people, 72 hours), which nobody actually works, so treat P0 as the plan and P1 as stretch. The remaining time is buffer for debugging and integration, the usual cause of hackathon slippage. P1 items start only once every P0 meets the definition of done below.

### 72-hour timeline and cut rules

**Submission deadline: Sunday 6 December 2026, 17:00 UTC** (noon EST), through the ETHGlobal Hacker Dashboard. The delivery order and issue-level acceptance criteria are tracked in the [roadmap issue](https://github.com/r0bops/MakerMind/issues/1).

| Hours | Milestone | Gate |
|---|---|---|
| 0–8 | #1 (scaffold + plugins), #2; quant ↔ agent JSON interface frozen; `MandateVault` extends `ScheduledVault`; harness recipes drafted for the 6 P0 journeys | Pool seeded, agents have UAIDs, `check-spec.sh` passes |
| 8–24 | #3, #4, #5; first HCS-10 proposal and veto on-chain | — |
| 24–36 | #6, #7: **first agent-selected SaucerSwap V2 transaction on HashScan** | **Hard gate.** If missed, drop all P1 except #10 and #11. |
| 36 | **Start the soak run** (#19) with the SaucerSwap V2 desk; the counter starts. Add each further venue when its gate passes | Must start by hour 40 so the measured numbers are real |
| 36–52 | #8, #18, #9, #10, #11, #12 | Demo runs end to end in replay mode; a new user completes onboarding in under 2 minutes |
| 48–60 | #14 live; shadow reports sent to pilot LPs; #13 | — |
| 60–66 | **Feature freeze.** Bug bash, usability test with 2 external people, README | Zero known P0 bugs |
| 66–72 | Record the video (plus a backup), collect quotes, final counter numbers, submit 2h early | Submitted by hour 70 |

### Product & UX spec (as built)

The plan had four screens: Onboard, Desk, Decisions and Approvals. The build folded decisions and approvals into the desk, where they appear as chat messages and summary boxes, and added the backtests as modes of the same desk.

| Screen | What the user sees | UX rules |
|---|---|---|
| **1. Set up your desk** (`/onboard`) | Name → capital → asset → venues → goal (protect capital first, steady fee income, maximise fees) → your own rules in plain language → the agent team → review → fund a wallet. Test tokens arrive and three real positions open. | No settings needed to start; a typed rule is read back as a limit before it is added; every position links to its mint transaction |
| **2. Live desk** (`/desk`) | Price or payoff curve, the agents as a graph, liquidity in each venue and the vault, the chat, and buttons to inject a volatility forecast or a large trade | Every agent step is a chat message; an approval is a message the owner answers; after each run a summary box says what happened and links the transactions on each chain |
| **3. Backtests** (`/desk?mode=depeg`, `?mode=hims`) | The same desk replaying the USDC depeg and the HIMS squeeze, with play and pause, and a summary against holding, a fixed range and a rule-based rebalancer | Replays are labelled as recorded prices with simulated fills |
| **4. Owner controls** (`/desk?manage=vault`) | The vault owner's exact approvals, heartbeat, revoke and withdraw, signed in HashPack | Signing requires the vault owner; anyone can read the state |
| **5. Evidence** (`/demo`, `/desk?view=live-decision`) | Recorded receipts, the live reference and executable quote, model votes and the risk verdict, with no wallet | If a source is down the screen shows `UNAVAILABLE` or `HOLD`, never a zero or an invented fill |

The desk uses one dark theme. A light mode and the empty-state sample decision from the plan were not built.

### Definition of done (applies to every P0)
1. Runs on testnet end to end with no manual steps
2. Every on-chain action is visible on HashScan and in the dashboard
3. Failure paths are handled (veto, rejected approval, insufficient balance, Mirror Node lag) with a clear UI state
4. Covered by at least one automated test (contract unit test or agent integration test)
5. Documented in the README in one paragraph

### Quality & demo reliability

*As built:* Playwright suites for the desk and demo, PostgreSQL integration tests for the exposure budget and the data budget, Foundry tests for the vault, scoring checks that reproduce the recorded scores, and a release script that verifies the hosted revision. The harness recipes and the `INVARIANT_BREACH` message below were the plan.
- **Hedera harness:** each P0 journey has a spec recipe with assertions and a Playwright smoke test. All 6 must pass before feature freeze (hour 60) and before recording the demo.
- **Tests:** Foundry unit tests for `MandateVault` limits (caps, slippage, pause, revoke, withdraw-only); golden-file tests for the quant engine (fixed inputs → expected ranking); one end-to-end test script per venue run in CI with GitHub Actions.
- **Safety invariants checked on every execution:** exposure ≤ cap, daily spend ≤ limit, reserve kept. A violation halts the agent and posts an `INVARIANT_BREACH` message to HCS.
- **Demo reliability:** **replay mode** (recorded market data plus a scripted news shock, deterministic) and **live mode**. Both are recorded. The pitch uses live mode, with replay mode as an instant fallback. Pre-funded backup accounts.
- **Observability:** structured logs for each agent; the dashboard shows the latency of the last cycle and any errors.

### Team operating model

| Member | Role | Owns (and has final say on) |
|---|---|---|
| Adrija Chakravorty | **Product lead**, quantitative risk | Scope and cut decisions, quant engine, Risk Officer policy, mandate presets, backtest and shadow report, demo script, validation, pitch |
| Roberto | **Engineering lead** | Architecture, vault and scheduling, venue adapters, HCS-10/14 agents, x402, onboarding and dashboard, CI and tests, template structure |

- **Cadence:** a 10-minute sync at hours 0, 8, 16, 24, 36, 48 and 60 covering progress against the gates, blockers, and cut or keep decisions. Decisions are logged in `DECISIONS.md`, which also shows judges how the team worked.
- **Interfaces first:** the quant ↔ agent JSON schema and the vault ABI are frozen at hour 8, so both people can work in parallel without blocking each other.
- **AI-assisted development:** AI coding agents handle the dashboard, adapters' boilerplate and tests. Humans own the vault, the risk rules and the quant model, and review every AI-written PR touching funds.
- **Cut authority:** if a gate is missed, Adrija decides what to cut, using the gate table, within 15 minutes; no debate.

### Design decisions

| Decision | Options considered | Choice | Rationale |
|---|---|---|---|
| Who signs transactions | LLM holds key / restricted Executor / vault only | Restricted Executor limited by `MandateVault` | The LLM can never take funds or exceed limits |
| Decision core | LLM decides everything / deterministic quant + LLM slow loop | Deterministic quant scoring, three models voting on the scored options, fixed risk rules last | Reproducible numbers; the models add context without inventing prices, and a split vote escalates instead of acting |
| Benchmark | APY / fees earned / **PnL vs holding** | PnL vs holding, after penalties | Loesch et al. show fees alone mislead [S1] |
| Agent coordination | Off-chain API calls / plain HCS / **HCS-10** | HCS-10 connection topic | Coordination is consensus-ordered and uses an ecosystem standard; plain HCS as fallback |
| Kill switch | Off-chain keeper / **HIP-1215 self-scheduling** | HIP-1215 | Doesn't depend on our servers being up; network-enforced |
| Owner approval | Safe-style multisig / ScheduleCreate + ScheduleSign / **exact approval on the vault** | Exact approval on the vault, with an optional standing mandate (changed from the planned scheduled transaction) | Binds position, amount, minimum and deadline on-chain; works once |
| x402 asset | USDC / **HBAR** | HBAR for the demo (USDC optional) | No token association needed; fewer failure points |
| Robinhood Chain venue | Mainnet / **testnet** | Testnet for transactions; mainnet pools read-only as the live price | Avoids eligibility restrictions [S6]; the mainnet pools are the only stock price that moves at weekends |
| Moving funds between chains | No bridge / Chainlink CCIP / Axelar / **LayerZero V2** | LayerZero omnichain tokens on testnet | The only option with a direct route for every pair of our three chains [S32] |
| Backtests | Replay trades into test pools / **simulate off-chain on recorded data** | Off-chain simulation with the same agents and engine | Repeatable, needs no chain, and uses real swap-level data |
| Demo events | Invented scenarios / **real, dated events** | USDC depeg (March 2023) and HIMS squeeze (August 2026); data in `data/` | Nobody has to trust invented numbers |
| Records | Public everywhere / **public on testnet, encrypted on mainnet** | Encrypted record with a signed commitment on HCS for mainnet | Verifiable without exposing the owner's strategy |
| Talking to the desk | Settings forms only / **chat and plain-language rules** | Chat, with the built-in reader as fallback when the model cannot be reached | LPs who aren't quants can state a goal in a sentence |
| Dashboard data | Separate feeds per view / **one event stream** | Every agent step is one event; all views read the same stream | The agent view, the log and the Hedera record cannot disagree |
| Volatility forecast | Fixed assumption / GARCH / **EWMA, then HAR-RV** | EWMA first | One line of code and good enough to drive range width; HAR-RV if time allows |
| Token standard on Hedera | ERC-20 / **HTS** | HTS | Matches SaucerSwap and SODAX assets |
| Repo base | Empty repo / scaffold-hbar `blank` / scaffold-hbar `payments-scheduler` | Planned `payments-scheduler`; built as a Next.js and Foundry repo that is itself a scaffold-hbar template | The vault needed its own approval and heartbeat logic |
| Solidity framework | Hardhat / **Foundry** | Foundry | Matches the template; fast fuzz tests for vault limits |
| Off-chain state | HCS only / in-memory / **PostgreSQL + HCS** | PostgreSQL for working state, HCS for the public record | A restarted executor must know what it already submitted; HCS alone is too slow to query for that |
| Local runtime | Separate processes / **Docker Compose** | Docker Compose for the dashboard and PostgreSQL; workers as separate commands | One command to run the desk; same layout in CI replay |
| Agent identity | ENS / ERC-8004 / **HCS-14 + HCS-11** | HCS-14 and HCS-11; the ENS track is not targeted and ERC-8004 is not used [S15] | Identity lives on the same network as the audit trail |
| Acceptance testing | Manual QA / Hedera harness recipes / **Playwright + CI** | Playwright and CI (the harness was planned and not used) | Machine-checked before each release |
| SaucerSwap tooling for the agent | Official `saucer-swap-plugin` (swaps only) / custom Agent Kit plugin / **vault adapter on the Hiero SDK** | Vault adapter on the Hiero SDK (the Agent Kit plugin was planned and not built) | Needs concentrated-liquidity position management through the vault |

### Post-hackathon roadmap
- **Month 1–2:** shadow mode with 10 interviewed LPs; calibrate parameters on their real fills; Aqua0 JIT policy API on testnet; publish the scaffold-hbar template; apply to SaucerSwap's market-maker programme.
- **Month 3–6:** guarded mainnet pilot with capped mandates (forex stablecoins, then SODAX and Robinhood stock tokens); V3 order-book quoting live; security audit of `MandateVault`; live 1inch Aqua strategies.
- **Month 6–12:** Intelligence API GA (Aqua0, the confidential partner, CoW solvers, 1inch resolvers) with x402 pay-per-decision; 200 mandates; Ethereum and Base.

---

## 8. Validation Strategy

### Already done

These are **customer discovery**. They show the problem is real; they are not yet product validation. Keep four counts separate and update them as they change: interviews **17**, shadow reports run with an outside LP **0**, pilots **0**, paying users **0**.

- **17 interviews** with independent forex-stablecoin LPs ($100k to a few million dollars); findings in §1
- **2 DeFi protocol partners:** **Aqua0** (named) and one confidential partner
- **Venue conversations:** Uniswap, Robinhood Chain, 1inch Aqua, SaucerSwap

### During the hackathon (three feedback cycles before submission)

| # | Cycle | Who | Output for judges |
|---|---|---|---|
| 1 | **Pre-build check (hour 0–4):** send the 5 most engaged interviewees a one-paragraph spec and 3 questions (would you delegate under these limits? what limit is a must-have? what would you pay?) | 5 LPs | Quotes and mandate defaults taken from their answers |
| 2 | **Shadow reports (hours 48–60):** run the backtest on each pilot LP's real pool or position (public data only): "what MakerMind would have done vs what you did vs holding" | 3–5 LPs | Their reactions as written quotes; number of shadow-mode sign-ups |
| 3 | **Partner demo (hours 60–68):** live demo to Aqua0 and the SaucerSwap team; post on SaucerSwap's governance forum (the V3 calibration thread [S3]) offering MakerMind as a maker for under-filled markets | Aqua0, SaucerSwap | Partner quote(s), a public forum thread, any letter of intent |

### Validation milestones

| Milestone | Target | Timeline |
|---|---|---|
| LPs agreeing to shadow mode | 5 of 17 | By submission |
| Written quotes (LPs and partners) | 3+ (at least 1 from Aqua0) | By submission |
| Letters of intent or pilot commitments | 2 LPs + Aqua0 | Within 2 weeks |
| Shadow-mode users | 10 | Month 1 |
| Fee-paying mandates | 3 | Month 3 |
| Monthly growth / churn | >20% / <5% | From month 3 |

---

## 9. Go-To-Market Strategy

### Target market
- **TAM:** liquidity provision across DEXs: $3.21T annual DEX volume and $63.2B DeFi TVL [S27], plus tokenized stocks ($3.86B [S8]) and FX stablecoins (small but growing; BIS shows mispricing that rewards good market makers [S9])
- **SAM:** independent LPs with $100k to a few million dollars, and bootstrapped protocols, on launch venues (SaucerSwap, Uniswap and 1inch Aqua on Robinhood Chain)
- **Beachhead:** forex-stablecoin LPs (our interviewees), then tokenized-stock LPs as 23/5 trading and weekend mint/burn gaps arrive

### Distribution channels
1. **Interviews → shadow report → mandate.** LPs see their own "MakerMind vs holding" result without depositing.
2. **Protocol partnerships.** Aqua0, the confidential partner and the venues embed the Intelligence API; each brings its LPs.
3. **SaucerSwap.** Its market-maker programme and governance forum, where it has publicly said it needs makers [S3].
4. **HashPack's stock-token users** [S7], as the second wave of LPs.
5. **Open source.** The scaffold-hbar template plus x402-paid signals, as a route to developers and other agents.

### Growth strategy
- Start with free shadow reports, convert to capped mandates, and grow AUM as the "beat holding" record builds
- Each protocol integration reaches all of that protocol's LPs
- x402 pay-per-decision lets other agents buy MakerMind's intelligence without a contract

---

## 10. Pitch Outline (also the demo script; under 4 minutes)

The uploaded video must be 2–4 minutes, and live finalist judging allows 4 minutes plus 3 for questions. The recorded video follows the product instead of the original problem-first outline; the problem and market case are in the pitch PDF and §1. Chapter cards on screen name each part.

1. **What MakerMind is.** A multi-agent market-making desk with your own goals and controls, on SaucerSwap and Uniswap across Hedera, Robinhood Chain and Ethereum.
2. **Create your desk.** Name, capital, venues chosen one by one, a goal, and a rule typed in plain language: "keep a minimum of 10% in SaucerSwap at all times".
3. **Your agent team.** Analyst, Quant, Risk Officer and Executor, and why the job is split.
4. **Fund a wallet.** Test tokens arrive and three real positions open, one per chain.
5. **Chat with your agents.** "Move 5 percent of my tokens from SaucerSwap to Uniswap." The liquidity moves across chains, and the transactions are shown on HashScan and Blockscout.
6. **A volatility forecast arrives.** The Analyst buys it over x402 and the desk pulls liquidity into the vault.
7. **A large sell hits the pool.** The price drops and the agents hedge to bring the exposure back inside the band.
8. **Why these markets.** Stablecoins, forex and tokenised stocks are calm most of the time and then jump. A real shock cannot be staged live, so two real ones are replayed.
9. **Backtest: USDC depeg, March 2023.** A paid warning, a full withdrawal before the pool breaks, worst loss 2.4%.
10. **Backtest: HIMS weekend squeeze, August 2026.** Half withdrawn before the squeeze, sold into the spike, re-entered after it settled.
11. **How it coordinates.** Hedera Consensus Service for the agents' messages and the signed record; LayerZero V2 between the owner's vaults.

### Key metrics to present (all sourced)
- $199.3M fees vs $260.1M impermanent loss → **−$60.8M vs holding** [S1]
- **25 days, zero external fills** on SaucerSwap V3 [S3]
- SaucerSwap TVL **about $17M** [S23]; tokenized stocks **$3.86B** [S8]; DEX volume **$3.21T a year** [S27]
- **Measured testnet usage**: 31 desk transactions through 6 December, with the counting rules ([docs/USAGE_METRICS.md](docs/USAGE_METRICS.md))
- Live decisions on 5 December: HOLD on a TSLA quote 67% from its reference, ESCALATE on a split model vote (README)
- Backtests: worst loss 2.4% vs 11.8% for a fixed range in the depeg; 10,297 vs 6,189 for the rule-based rebalancer in the HIMS squeeze (README)

---

## Appendix A — Build cheat sheet (verified)

- **SaucerSwap V2 testnet** [S10]: Factory `0.0.1197038` · NonfungiblePositionManager `0.0.1308184` · SwapRouter `0.0.1414040` · QuoterV2 `0.0.1390002` · WHBAR wrapper contract `0.0.15057` · WHBAR HTS token `0.0.15058` · V2 LP NFT collection `0.0.1310436` (token IDs confirmed on the testnet Mirror Node, 4 Dec 2026). Get EVM addresses from `GET https://testnet.mirrornode.hedera.com/api/v1/contracts/{id}`. Use the Uniswap V3 SDK for tick math; `factory.mintFee()` returns tinycents; recommended gas for mint is 900k.
- **SaucerSwap V3 order book** [S11]: `https://testnet-orderbook-api.saucerswap.finance`. Flow: `/auth/challenge` → `/auth/verify` (JWT) → `GET /signature/domain` → `POST /orders/build` → sign EIP-712 → `POST /orders/save`; cancel with `/cancel` or `/cancel/all`.
- **HIP-1215** [S12]: system contract `0x16b`. `scheduleCall(to, expirySecond, gasLimit, value, data)`, `hasScheduleCapacity`, `deleteSchedule`. Package `@hiero-ledger/hiero-contracts@0.2.0`; see the "AlarmClockSimple" tutorial. The vault must hold HBAR.
- **x402** [S14]: `@x402/hedera`, network `hedera:testnet`. Facilitators: `https://x402.org/facilitator` (fee payer `0.0.9185802`), `https://api.testnet.blocky402.com`, `https://testnet.facilitator.launa.dev`. Testnet USDC is `0.0.429274` (Circle faucet).
- **HOL standards SDK** [S13, S15]: `@hashgraphonline/standards-sdk`: `HCS10Client.createAgent`, `submitConnectionRequest`, `handleConnectionRequest`, `sendMessage`, `getMessages`; `HCS14Client.createUaid`. Pin the version.
- **ERC-8004 on Hedera testnet** [S16]: IdentityRegistry `0x8004A818BFB912233c491871b3d84c89A494BD9e` *(verify on HashScan)*. Not used in the build.
- **Robinhood Chain testnet** [S21]: chain 46630 · RPC `https://rpc.testnet.chain.robinhood.com` (for past state use `https://robinhood-testnet.drpc.org`) · faucet `https://faucet.testnet.chain.robinhood.com` (stock tokens). Uniswap v4 on testnet, as used by the build: PoolManager `0x8366a39CC670B4001A1121B8F6A443A643e40951` · PositionManager `0x58daec3116aae6D93017bAAea7749052E8a04fA7` · Quoter `0x4E474422826915f36597348CC183330EdD9EEF31`. Mainnet Uniswap v3 NonfungiblePositionManager `0x73991a25c818bf1f1128deaab1492d45638de0d3` [S20] *(verify; mismatched deployments have been reported)*.
- **LayerZero V2** [S32]: Hedera testnet ID 40285, endpoint `0xbD672D1562Dd32C23B563C989d8140122483631d` · Sepolia ID 40161, endpoint `0x6EDCE65403992e310A62460808c4b910D972f10f` · Robinhood Chain testnet ID 40451, endpoint `0x3acaaf60502791d199a5a5f0b173d78229ebfe32`. On Hedera the fee quote is in tinybars and the transaction value in weibars (multiply by 10^10); HTS tokens need 8 decimals or fewer. Explorer: testnet.layerzeroscan.com.
- **Uniswap** [S31]: Trading API `https://trade-api.gateway.uniswap.org/v1` · Liquidity API `https://liquidity.api.uniswap.org` · key from the Uniswap developer dashboard · skills `npx skills add Uniswap/uniswap-ai`. Sepolia v3: Factory `0x0227628f3F023bb0B980b67D528571c95c6DaC1c`, position manager `0x1238536071E1c677A632429e3655c799b22cDA52`, SwapRouter02 `0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E`, QuoterV2 `0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3`.
- **Live stock-token price**: Robinhood Chain mainnet RPC `https://rpc.mainnet.chain.robinhood.com`; NVDA/USDG v3 pool `0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3` (`slot0()`), or GeckoTerminal `https://api.geckoterminal.com/api/v2/networks/robinhood/pools/<address>`.
- **Chainlink on Hedera testnet** *(verify on-chain)*: HBAR/USD `0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a` · USDC/USD `0xb632a7e7e02d76c0Ce99d9C62c7a2d1B5F92B6B5` · USDT/USD `0x06823de8E77d708C4cB72Cbf04495D67afF4Bd37`. No stock feeds. Pyth is not used (key required, stock feeds stop at weekends, Hedera no longer supported).
- **Signals**: Crypto Fear & Greed `https://api.alternative.me/fng/?limit=0&format=json` · VIX `https://fred.stlouisfed.org/graph/fredgraph.csv?id=VIXCLS` · Deribit DVOL `https://www.deribit.com/api/v2/public/get_volatility_index_data`.
- **1inch Aqua** [S22]: `0x1111113ccf1426a8e30e2bff5e005d929bf6a90a` (same address on all chains, including Robinhood Chain mainnet); npm `@1inch/aqua`; `ship()` / `dock()`; example app XYCSwap.
- **Hedera Agent Kit** [S19]: `@hashgraph/hedera-agent-kit@4.2.0`; modes AUTONOMOUS and RETURN_BYTES; `create-hedera-agent`. Not used in the build.
- **scaffold-hbar** [S28]: `npx scaffold-hbar@latest <name> --template payments-scheduler --frontend nextjs-app --solidity-framework foundry --network testnet --package-manager yarn`. Other templates: `blank`, `hedera-demo`, `cross-chain-dca`, `bridge`, `oracles`, `tokenize-subscriptions`, `x402-pay-per-use`. Third-party templates: `--template owner/repo[#branch]` plus an optional `template.json`. Hedera Skills are installed by default (`--skip-hedera-skills` to opt out).
- **Hedera harness** [S30]: `/plugin marketplace add hedera-dev/hedera-skills` → `/plugin install hedera-harness`. Skills: `/create-harness-spec`, `/review-harness-spec`, `harness-spec-anatomy` (`scripts/check-spec.sh <project-root>`). Run: `hedera-harness run .harness/spec.yaml --max-attempts 3`; lint: `hedera-harness doctor .harness/spec.yaml --recipe-only`. Playwright: `yarn add -D playwright`.

---

## Parking Lot (future ideas)

- Live SaucerSwap V3 quoting that accounts for maker rebates (capped at 25%; DOVU/HBAR is −20 bp for makers [S3])
- CoW solver and 1inch Fusion resolver integration
- Delegated-inventory market-making for protocol treasuries (DOVU-style [S3])
- Competing strategy agents in one mandate, with capital allocated by risk-adjusted track record
- Model to hedge the gap between on-chain and off-chain FX prices for forex stablecoins (BIS WP 1340 [S9])
- Using `uiMultiplier()` (ERC-8056) for corporate actions on stock tokens [S6]

---

## Sources

- [S1] Loesch et al., "Impermanent Loss in Uniswap v3" — https://arxiv.org/abs/2111.09192
- [S2] Milionis, Moallemi, Roughgarden, Zhang, "Automated Market Making and Loss-Versus-Rebalancing" — https://arxiv.org/abs/2208.06046
- [S3] SaucerSwap V3 Order Book Calibration RFC (9 Jul 2026) — https://gov.saucerswap.finance/t/saucerswap-v3-order-book-calibration-contract-migration-market-set-and-fee-configuration/385 ; routing / unified quote selection — https://docs.saucerswap.finance/protocol/routing
- [S4] Aqua0 profile — https://f4.fund/startups/aqua0
- [S5] NYSE Arca extended-hours memo (10 Nov 2026) — https://www.nyse.com/publicdocs/nyse/markets/nyse-arca/rule-interpretations/2026/Extended_Hours_Trading_(Arca_Equities)_(11.10.2026).pdf ; Nasdaq 23/5 — https://www.nasdaq.com/23-5-trading
- [S6] Robinhood Stock Tokens docs — https://docs.robinhood.com/chain/stock-tokens/
- [S7] HashPack tokenized stocks via SODAX (trade press) — https://genfinity.io/2026/10/08/hashpack-stock-trading-live-sodax/
- [S8] rwa.xyz tokenized stocks (3 Dec 2026) — https://app.rwa.xyz/stocks
- [S9] BIS Working Paper 1340 (Mar 2026) — https://www.bis.org/publ/work1340.htm
- [S10] SaucerSwap contract deployments and V2 liquidity docs — https://docs.saucerswap.finance/developerx/contract-deployments ; https://docs.saucerswap.finance/developers/v2/liquidity/new-liquidity-position.md
- [S11] SaucerSwap order-book API — https://docs.saucerswap.finance/api-reference/orderbook/overview
- [S12] HIP-1215 — https://github.com/hashgraph/hedera-improvement-proposal/blob/main/HIP/hip-1215.md ; tutorial — https://docs.hedera.com/evm/tutorials/hedera/hss-evm/part1-schedule-calls.md
- [S13] HCS-10 — https://hol.org/docs/standards/hcs-10/
- [S14] Hedera x402 docs and facilitators — https://docs.hedera.com/solutions/ai/x402 ; https://docs.hedera.com/solutions/ai/x402/facilitators
- [S15] HCS-14 — https://hol.org/docs/standards/hcs-14/
- [S16] ERC-8004 — https://eips.ethereum.org/EIPS/eip-8004 ; deployments — https://github.com/erc-8004/erc-8004-contracts
- [S17] Hedera mainnet fees — https://docs.hedera.com/hedera/networks/mainnet/fees
- [S18] HIP-755 — https://github.com/hashgraph/hedera-improvement-proposal/blob/main/HIP/hip-755.md ; hedera-wallet-connect — https://github.com/hashgraph/hedera-wallet-connect
- [S19] Hedera Agent Kit JS — https://github.com/hashgraph/hedera-agent-kit-js
- [S20] Uniswap on Robinhood Chain — https://blog.uniswap.org/robinhood-chain-is-live ; deployments — https://developers.uniswap.org/docs/protocols/v3/deployments/v3-robinhood-chain-deployments
- [S21] Robinhood Chain testnet — https://docs.robinhood.com/chain/connecting
- [S22] 1inch Aqua — https://github.com/1inch/aqua ; launch — https://theblock.co/post/409866/1inch-launches-aqua-publicly-a-shared-liquidity-layer-for-defi-across-13-chains
- [S23] DeFiLlama SaucerSwap / Hedera TVL (3–4 Dec 2026) — https://defillama.com/protocol/saucerswap
- [S24] Yieldera, ICHI on SaucerSwap (ecosystem research; verify before citing)
- [S25] CircuitAI (single source) — https://cryptobriefing.com/circuitai-ai-liquidity-agent-uniswap-robinhood-chain/
- [S26] DeFiLlama liquidity-manager TVLs (Nov 2026)
- [S28] scaffold-hbar docs — https://docs.hedera.com/solutions/tools/scaffold-hbar ; README — https://raw.githubusercontent.com/hedera-dev/create-scaffold-hbar/main/README.md
- [S29] Hedera Skills marketplace — https://github.com/hedera-dev/hedera-skills
- [S30] hedera-harness plugin — https://claudemarketplaces.com/plugins/hedera-dev-hedera-skills/hedera-harness
- [S31] Uniswap developer docs — https://developers.uniswap.org/docs/uniswap-ai/overview ; Trading API chains — https://developers.uniswap.org/docs/trading/swapping-api/supported-chains ; deployments — https://developers.uniswap.org/docs/protocols/v4/deployments
- [S32] LayerZero deployments — https://metadata.layerzero-api.com/v1/metadata/deployments ; scaffold-hbar `bridge` template — https://docs.hedera.com/solutions/tools/scaffold-hbar
- [S27] DeFiLlama DEX volume / DeFi TVL / Uniswap TVL (4 Dec 2026) — https://api.llama.fi/overview/dexs

**Cite with care:** the "49.5% of v3 LPs had negative returns" figure (Bancor-commissioned) and the "85% of concentrated liquidity is underused" figure (1inch-commissioned) were left out on purpose. SODAX details and CircuitAI come from single or trade-press sources.
