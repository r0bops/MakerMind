<h1 align="center">🧠 MakerMind</h1>

<p align="center">
  <b>A multi-agent market making desk with custom goals and controls<br>for independent LPs and bootstrapped DeFi protocols.</b>
</p>

<p align="center">
  <a href="https://github.com/r0bops/MakerMind/actions/workflows/verify.yml"><img alt="Verify MakerMind" src="https://github.com/r0bops/MakerMind/actions/workflows/verify.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/r0bops/MakerMind/actions/workflows/scaffold-hbar.yml"><img alt="Scaffold HBAR template" src="https://github.com/r0bops/MakerMind/actions/workflows/scaffold-hbar.yml/badge.svg?branch=main"></a>
  <a href="https://ethglobal.com/showcase/makermind-j5orp"><img alt="ETHGlobal Agentic Markets" src="https://img.shields.io/badge/ETHGlobal-Agentic%20Markets-5b6cff"></a>
  <br>
  <a href="#how-we-use-hedera"><img alt="Hedera" src="https://img.shields.io/badge/Hedera-HCS%20%C2%B7%20HTS%20%C2%B7%20HIP--1215-8fdcb0?logo=hedera&logoColor=white"></a>
  <a href="#how-we-use-uniswap"><img alt="Uniswap v3 and v4" src="https://img.shields.io/badge/Uniswap-v3%20%C2%B7%20v4-ff007a?logo=uniswap&logoColor=white"></a>
  <a href="#markets-and-venues"><img alt="SaucerSwap V2" src="https://img.shields.io/badge/SaucerSwap-V2-39d98a"></a>
  <a href="docs/X402_SIGNAL.md"><img alt="x402 payments" src="https://img.shields.io/badge/x402-HBAR%20payments-f5f5f5"></a>
  <a href="#agent-identity"><img alt="HCS-10 agents" src="https://img.shields.io/badge/HCS--10-agent%20messaging-8259ef"></a>
</p>

<p align="center">
  <a href="https://makermind.fullmetal.finance/"><b>Live desk</b></a> ·
  <a href="https://ethglobal.com/showcase/makermind-j5orp">Demo video</a> ·
  <a href="docs/JUDGE_GUIDE.md">Verify in five public records</a>
</p>

You put your tokens in a vault and set your own goals and guardrails. Your agent desk team then rebalances your liquidity autonomously on SaucerSwap and Uniswap, across Hedera, Robinhood Chain and Ethereum while always staying within your guardrails. The desk gets ahead of risk using data and advisory it buys from specialised data agents with x402 payments.

Your dedicated agent team decides whether to keep a position, shrink it, move it to another venue, hedge it, or pull the liquidity before disaster strikes. You can chat with your multi-agent team at any time to change your goals or tighten the limits.

MakerMind is especially built for **stablecoins, forex and tokenised stocks**. These markets are calm most of the time and then move in sudden jumps, and the warning usually appears outside the pool before it appears inside it.

- **Why a team of agents?** Separation of duties - Proposing, pricing, risk approval and execution are handled by different agents, so no single model's judgement is enough to move funds and agents check eachother's decisions. MakerMind uses an agentic architecture similar to the real-world market making desks.
- **Why store every decision?** Accountability - Each proposal, veto, approval and settlement is written to a signed Hedera record, so you can review what the desk saw and why it acted, or chose not to. On testnet the record is public, which lets us track verifiable decisions and fine-tune the models. On mainnet it is encrypted with your key: Hedera holds only a signed commitment, so the record stays verifiable without exposing your strategy.
- **Why give agents an identity?** Attribution - Each agent signs with its own key and holds only the permissions its role needs, so anyone can verify which agent said what. Every agent carries an on-chain identity on Hedera (HCS-14), linked to a public profile (HCS-11).

![The MakerMind desk running on SaucerSwap and Uniswap across three chains](docs/images/makermind-dashboard.png)

_The live desk signing on-chain. Left: the price, with each resize and reduction marked, and the liquidity on each venue. Centre: the agents and the Hedera record, with settled receipts. Right: one pass of the desk. The Analyst pays the quant model agent for a volatility forecast over x402, the Quant scores a 60% withdrawal against keeping the position, the Risk Officer approves it, and the Executor settles it inside the owner's rules._

Built for ETHGlobal Agentic Markets. Tracks: **Hedera · Smartest DeFi Agent** and **Uniswap Foundation · Build with Uniswap**.

## The problem

Providing liquidity is a lot like selling an option on volatility. You earn fees while the price stays put, and you lose against simply holding the tokens when it moves. Three markets share a pattern: long quiet stretches, then a sudden jump that a fixed range cannot survive.

| Market               | What goes wrong for a liquidity provider                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| **Stablecoins**      | A depeg. The pool hands you the failing coin all the way down.                                         |
| **Forex**            | Rates jump on central bank news and at the weekend, while a fixed range sits still.                    |
| **Tokenised stocks** | The stock market closes but the token keeps trading. Squeezes and gaps happen when nobody is watching. |

A professional market-making desk handles this by adjusting all day. It widens a range, pulls capital before a shock, hedges, and moves money to wherever the trading is. Two groups cannot do that efficiently today:

- **Independent LPs** cannot watch several markets around the clock, so most pick one pool and a fixed range and hope.
- **Bootstrapped DeFi protocols** need a healthy market for their own token and cannot afford to hire a market maker.

## What makes MakerMind different

|                                       | Fixed-range LP | Rebalancing bot     | Managed vault      | **MakerMind**                       |
| ------------------------------------- | -------------- | ------------------- | ------------------ | ----------------------------------- |
| Acts before the shock                 | No             | No, it reacts after | Depends on manager | **Yes, from paid warning signals**  |
| Works across several venues           | No             | No                  | Sometimes          | **Yes, two venues on three chains** |
| Uses pools and an order book          | No             | No                  | Rarely             | **Yes**                             |
| Follows your own goals and limits     | No             | One fixed rule      | The manager's      | **Yes**                             |
| You keep custody                      | Yes            | Usually             | No                 | **Yes**                             |
| You can see why each action was taken | n/a            | No                  | No                 | **Yes, on a verifiable record**     |

In short: the judgement of a desk, the custody of doing it yourself, and a verifiable record of every call.

## How it works

```mermaid
flowchart LR
    DA["Data agents<br/>volatility, depeg and<br/>flow signals"]
    MK["Market prices<br/>pools, order book,<br/>outside references"]
    A["Analyst<br/>reads the market,<br/>proposes a move"]
    Q["Quant<br/>scores every option<br/>against holding"]
    R{"Risk Officer<br/>checks your limits"}
    H["Hold, or<br/>ask the owner"]
    Y["You<br/>goals, limits,<br/>approvals"]
    E["Executor<br/>restricted key"]
    V["Your vault"]
    S["SaucerSwap<br/>on Hedera<br/>pool + order book"]
    RH["Uniswap<br/>on Robinhood Chain<br/>pool"]
    U["Uniswap<br/>on Ethereum<br/>pool"]
    L[("Hedera Consensus Service<br/>every decision, signed")]

    DA -- "paid per reading (x402)" --> A
    MK --> A
    A --> Q --> R
    R -- veto --> H
    R -- approve --> Y
    Y -- "inside your limits,<br/>or you sign" --> E
    E --> V
    V --> S
    V --> RH
    V --> U
    A -.-> L
    R -.-> L
    E -.-> L

    classDef data fill:#99f6e4,stroke:#0f766e,color:#042f2e
    classDef analyst fill:#93c5fd,stroke:#1d4ed8,color:#0b1b3a
    classDef quant fill:#c4b5fd,stroke:#6d28d9,color:#1e1040
    classDef risk fill:#fdba74,stroke:#c2410c,color:#3b1203
    classDef you fill:#f3f4f6,stroke:#374151,color:#111827
    classDef exec fill:#86efac,stroke:#15803d,color:#052e16
    classDef vault fill:#fde68a,stroke:#b45309,color:#3a2203
    classDef saucer fill:#5fdc5a,stroke:#166534,color:#052e16
    classDef robin fill:#d9f99d,stroke:#4d7c0f,color:#1a2e05
    classDef uni fill:#f9a8d4,stroke:#be185d,color:#500724
    classDef ledger fill:#1f2937,stroke:#111827,color:#ffffff
    classDef hold fill:#fecaca,stroke:#b91c1c,color:#450a0a
    class DA,MK data
    class A analyst
    class Q quant
    class R risk
    class Y you
    class E exec
    class V vault
    class S saucer
    class RH robin
    class U uni
    class L ledger
    class H hold
```

| Who              | What it does                                                                                        | AI or fixed rules?                       |
| ---------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **Data agents**  | Sell readings such as a volatility forecast or a depeg warning. Paid per reading in HBAR over x402. | Outside services                         |
| **Analyst**      | Reads prices on each venue, decides which data is worth buying, and proposes a move.                | AI models                                |
| **Quant**        | Scores every possible action against one baseline: what if you had just held the tokens?            | Fixed maths, the same answer every time  |
| **Risk Officer** | Checks the proposal against your limits and the state of the market. Can veto.                      | Fixed rules. A model cannot overrule it. |
| **You**          | Set the goals and limits, approve what you chose to be asked about, pause or withdraw at any time.  | Human                                    |
| **Executor**     | Sends the approved transaction once, then checks the result against the chain.                      | Code with a restricted key               |

## Why a team of agents and not one

One agent with one key would be simpler to build. It would also mean one model's mistake moves your money. MakerMind splits the job the way a trading desk does:

1. **Nobody approves their own idea.** The Analyst proposes and a separate Risk Officer approves or vetoes. The Risk Officer runs on fixed rules, so a model that is wrong, or fooled by bad data, cannot talk its way past it.
2. **Each agent can only do its own job.** The Analyst's key can spend a small data budget. The Executor's key can only carry out approved actions. Neither can withdraw your funds. A single agent would need all of those powers at once.
3. **Each job gets the right tool.** Reading a messy market is a job for AI models. Scoring is plain maths that anyone can re-run. Limits are hard rules. One model doing all three would be guessing at the maths.
4. **Disagreement is useful.** Three models look at the same options independently. When they split, the desk stops and asks you. A single agent is never unsure in a way you can see.
5. **You can see who said what.** Agents sign their own messages on Hedera (HCS-10), and every agent has a verifiable Hedera identity (an HCS-14 identifier linked to an HCS-11 profile). Afterwards you can tell whether a bad outcome came from a bad proposal, a missed veto or a failed transaction.

## How the desk decides

Each pass runs the same five checks, in order. If any one fails, the desk does nothing and records why.

1. **Can the price be trusted?** The pool price is compared with an outside reference, such as Kraken or Robinhood's stock-token quote. If the market is closed, the reference is stale, or the two prices are too far apart, the answer is HOLD.
2. **What are the options?** Keep the position, remove part of it, change the range, move it to another venue, or hedge. The Quant works out what each would be worth after fees and trading costs, and compares it with holding.
3. **Do the models agree?** Three models look at the scored options independently. If they split, the desk does not act. It escalates to the owner.
4. **Is it inside your limits?** The Risk Officer checks things like the largest single action and how much can sit on one venue. Anything outside is vetoed, and the veto stays visible.
5. **Has the owner allowed it?** Either the action falls inside a standing mandate you set in advance, or you sign the exact terms: this position, this amount, this minimum received, this deadline.

Only then does the Executor send the transaction.

Two real results from 5 December 2026:

- **Tokenised stock, TSLA/USDG on Robinhood Chain testnet: HOLD.** The US market was closed and the pool quote was 67% away from the reference. Check 1 failed, so nothing else ran.
- **Stablecoin pair on Hedera testnet: ESCALATE.** The price check passed (2.15% apart, limit 3%), but one model said hold and two said ask the owner. No reduction was signed.

Both are on the public testnet record. The desk refusing to trade on a bad price is a result we want to show. [Full write-up](docs/LIVE_DECISION.md)

We benchmarked Jev, GPT-6 Luna Decision and Gemini Decision on seven historical cases and seven held-out scenarios. In one stress test, all three chose to reduce liquidity, yet each put the chance of safe execution below 35%. We used that result to check the desk’s voting rule. A safety estimate below 50% blocks execution. [Benchmark results](docs/evidence/decision-model-benchmark.json)

## Markets and venues

| Venue          | Chain           | Pool | Order book | In the demo                                                 |
| -------------- | --------------- | ---- | ---------- | ----------------------------------------------------------- |
| **SaucerSwap** | Hedera          | Yes  | Yes        | Stablecoin pair and a mock stock token, on Hedera testnet   |
| **Uniswap**    | Robinhood Chain | Yes  | No         | Tokenised stocks: TSLA position on testnet, NVDA live price |
| **Uniswap**    | Ethereum        | Yes  | No         | WETH position on the Sepolia testnet. Mainnet is planned.   |

A venue is where the desk trades. A chain is where that venue runs. MakerMind works on two venues across three chains, and settles its decision record on Hedera whichever chain the trade is on.

| Market           | In the demo                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| Stablecoins      | USDC depeg backtest, and a funded stablecoin pair on Hedera testnet                              |
| Tokenised stocks | HIMS squeeze backtest, a funded TSLA position and live NVDA prices on Robinhood Chain            |
| Forex            | The same engine applies to non-dollar stablecoin pairs. There is no forex pair in this demo yet. |

![Agents coordinate over the Hedera Consensus Service; LayerZero V2 and hash-bound authorization carry the decision to SaucerSwap on Hedera and Uniswap on Robinhood Chain and Ethereum](docs/images/cross-chain-coordination.png)

_Hedera coordinates the agents. A decision agreed over HCS-10 becomes an authorization bound to the hash of the exact action, and LayerZero V2 carries it to the venue's chain._

The desk holds a funded testnet position on each of the three chains and reads all three live. One exposure budget covers them all, so moving liquidity from one venue to another can never add up to more risk than you allowed. Tokens move between chains through owner-controlled bridge vaults over LayerZero V2. On 6 December 2026 a test token crossed all six routes between Hedera, Robinhood Chain and Ethereum Sepolia, each transfer approved by the owner and sent by a restricted executor, with automatic deliveries in 44 to 135 seconds. [Bridge run and receipts](docs/BRIDGE_TESTNET.md#public-round-trip-6-december-2026)

On SaucerSwap the desk has two ways to trade, and it picks one for each action:

| Route                     | Sure to fill?          | Cost                            | Used when                                  |
| ------------------------- | ---------------------- | ------------------------------- | ------------------------------------------ |
| Swap on the pool          | Yes                    | Pool fee plus price impact      | The trade is urgent                        |
| Take from the order book  | Yes, if there is depth | Taker fee plus the spread       | The book's price beats the pool after fees |
| Rest an order on the book | No                     | No fee, and it earns the spread | The trade can wait                         |

The Quant puts all three on one scale: expected cost, including the chance a resting order never fills. In calm markets resting an order is cheapest. In fast markets the desk swaps straight away. An exit triggered by a warning never waits on the book. On Robinhood Chain and Ethereum the desk trades through Uniswap pools only. [Order book economics](docs/ORDERBOOK_ECONOMICS.md) · [Moving between venues](docs/VENUE_SHIFT.md)

### Why Uniswap

Uniswap is the primary market for the people MakerMind serves.

- **It is where independent LPs already are.** Uniswap is one of the largest venues for liquidity providers, and concentrated liquidity, the model that makes active management worth doing, started there.
- **Bootstrapped protocols launch their markets on it.** A new token's first pool is usually a Uniswap pool, and many DeFi protocols are built directly on top of it. Those teams are the ones who cannot afford a market maker.
- **It is the venue for tokenised stocks on Robinhood Chain.** That is one of the three markets we built MakerMind for.
- **The same maths carries across venues.** SaucerSwap's pools use the same concentrated liquidity model, so one scoring engine covers every venue on the desk.

A desk that could not run on Uniswap would miss most of its users. So Uniswap is the first venue MakerMind supports, on two chains, with a third planned.

### How we use Uniswap

MakerMind is entered in the Uniswap Foundation track. This repository is public and open source, our developer feedback is in [FEEDBACK.md](FEEDBACK.md), and that file is linked in our submission to the [Uniswap Developer Feedback Form](https://developers.uniswap.org/hackathon-feedback).

| Part                          | What it does in MakerMind                                                                                                                                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Uniswap v4 contracts**      | Mint, read and reconcile the funded TSLA/USDG position on Robinhood Chain testnet, and price every decision with the v4 quoter.                                                                                                     |
| **Uniswap v3 contracts**      | Read and value the funded WETH position on Ethereum Sepolia.                                                                                                                                                                        |
| **Uniswap Trading API**       | Live executable TSLA/USDG quote on Robinhood Chain mainnet, shown on `/desk?view=live-decision` beside the testnet quote. The same adapter quotes Sepolia.                                                                          |
| **Uniswap SDKs**              | The v4 planner builds mint, increase, decrease and collect calls. The v3 SDK values the Sepolia NFT and computes fee growth for the Robinhood position. Judges can preview collection at a live testnet block from `/demo#uniswap`. |
| **Uniswap AI (`uniswap-ai`)** | The `swap-integration` skill is in the repo for our coding agents. The Trading API adapter was written and checked against it.                                                                                                      |

**Where to find the code**

| Integration                                | Code                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trading API: request, call, response       | [`uniswap-trading-api.mjs` L39-L52](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-trading-api.mjs#L39-L52) (request) · [L94-L111](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-trading-api.mjs#L94-L111) (call) · [L60-L92](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-trading-api.mjs#L60-L92) (response)                                                                                                      |
| Trading API: in the live decision endpoint | [`decision/route.js` L15-L35](https://github.com/r0bops/MakerMind/blob/main/packages/dashboard/app/api/desk/live-decision/route.js#L15-L35) · card on the page: [Desk market decision](packages/dashboard/app/desk/live-decision.jsx)                                                                                                                                                                                                                                                           |
| Trading API: tests and command             | [`uniswap-trading-api.test.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/test/uniswap-trading-api.test.mjs) · `npm run uniswap:quote`                                                                                                                                                                                                                                                                                                                                   |
| Uniswap SDK position management            | [Planner](packages/decision/uniswap-sdk.mjs) · [Owner terms and preflight](packages/decision/uniswap-v4-position.mjs) · [Run the local fork or preview a public position](docs/UNISWAP_VENUE_CHECK.md#preview-an-existing-position) · `npm run uniswap:sdk-check`                                                                                                                                                                                                                               |
| v4 quoter: size-specific executable quote  | [`robinhood-quote.mjs` L65-L124](https://github.com/r0bops/MakerMind/blob/main/packages/decision/robinhood-quote.mjs#L65-L124)                                                                                                                                                                                                                                                                                                                                                                    |
| v4 position: pool check, mint, reconcile   | [`uniswap-v4-position.mjs` L5-L12](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L5-L12) (contracts) · [L78](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L78) (pool check) · [L92](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L92) (mint) · [L210](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L210) (reconcile) |
| v4 position: live value and fees           | [`robinhood-position.mjs` L401](https://github.com/r0bops/MakerMind/blob/main/packages/decision/robinhood-position.mjs#L401)                                                                                                                                                                                                                                                                                                                                                                    |
| v3 position on Sepolia                     | [`sepolia-position.mjs` L40](https://github.com/r0bops/MakerMind/blob/main/packages/decision/sepolia-position.mjs#L40)                                                                                                                                                                                                                                                                                                                                                                          |
| Range and amount maths (v3 and v4)         | [`uniswap-math.mjs` L39-L70](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-math.mjs#L39-L70)                                                                                                                                                                                                                                                                                                                                                                          |
| Uniswap AI skill                           | [`.agents/skills/swap-integration/SKILL.md`](https://github.com/r0bops/MakerMind/blob/main/.agents/skills/swap-integration/SKILL.md)                                                                                                                                                                                                                                                                                                                                                            |

**Contracts and positions**

| Chain                             | Contract or position     | Address                                                                                                                                                                                                                                                                  |
| --------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Robinhood Chain testnet (`46630`) | v4 PoolManager           | [`0x8366a39CC670B4001A1121B8F6A443A643e40951`](https://explorer.testnet.chain.robinhood.com/address/0x8366a39cc670b4001a1121b8f6a443a643e40951)                                                                                                                          |
|                                   | v4 PositionManager       | [`0x58daec3116aae6D93017bAAea7749052E8a04fA7`](https://explorer.testnet.chain.robinhood.com/address/0x58daec3116aae6d93017baaea7749052e8a04fa7)                                                                                                                          |
|                                   | v4 Quoter                | [`0x4E474422826915f36597348CC183330EdD9EEF31`](https://explorer.testnet.chain.robinhood.com/address/0x4E474422826915f36597348CC183330EdD9EEF31)                                                                                                                          |
|                                   | TSLA/USDG pool ID        | `0x38f88da1f16ec1ddafcb2be5b3a0ee82ea9944da87a009e9b5e6fbfb94ba384b` (0.30% fee, tick spacing 60)                                                                                                                                                                        |
|                                   | Our position             | [NFT `1103185`](https://explorer.testnet.chain.robinhood.com/token/0x58daec3116aae6d93017baaea7749052e8a04fa7/instance/1103185) · [mint transaction](https://explorer.testnet.chain.robinhood.com/tx/0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a) |
| Ethereum Sepolia (`11155111`)     | v3 PositionManager       | [`0x1238536071E1c677A632429e3655c799b22cDA52`](https://sepolia.etherscan.io/address/0x1238536071e1c677a632429e3655c799b22cda52)                                                                                                                                          |
|                                   | WETH/USDC 0.05% pool     | [`0x12c9dd87e0194edd8d54547e0447e4bc38e87f9e`](https://sepolia.etherscan.io/address/0x12c9dd87e0194edd8d54547e0447e4bc38e87f9e)                                                                                                                                          |
|                                   | Our position             | [NFT `235356`](https://app.uniswap.org/positions/v3/ethereum_sepolia/235356) · [mint transaction](https://sepolia.etherscan.io/tx/0xd8dbadfba33566fc0fe5170ec0c8421b30a1665070922c00cecd13b0c51db457)                                                                    |
| Robinhood Chain mainnet (`4663`)  | TSLA token (Trading API) | `0x322F0929c4625eD5bAd873c95208D54E1c003b2d`                                                                                                                                                                                                                             |
|                                   | USDG token (Trading API) | `0x5fC5360D0400a0fD4f2af552ADD042D716F1d168`                                                                                                                                                                                                                             |

The Trading API does not cover Robinhood Chain testnet, so the testnet position is quoted on chain and the mainnet market through the API. The API quote is a cross-check shown beside the decision. It does not change the decision. It needs `UNISWAP_API_KEY` on the server; without a key the card is left off the page. [Venue check](docs/UNISWAP_VENUE_CHECK.md) · [Position report](docs/DESK_POSITION_REPORT.md)

## You keep control of the money

The position lives in a vault contract, `MandateVault`, that you own. The Executor has its own key, and that key can only do what you approved.

```mermaid
stateDiagram-v2
    direction LR
    Active: Active (executor may act inside your approvals)
    Safe: Withdraw-only (executor is locked out)
    classDef on fill:#86efac,stroke:#15803d,color:#052e16
    classDef off fill:#fdba74,stroke:#c2410c,color:#3b1203
    class Active on
    class Safe off
    [*] --> Active: you set the executor and start the heartbeat
    Active --> Active: executor checks in on time
    Active --> Safe: a check-in is missed
    Safe --> Active: you re-arm it
    Safe --> [*]: you withdraw
```

- **Approvals are exact.** An approval names the position, the amount, the minimum you receive and a deadline. It works once.
- **A standing mandate is optional.** The newer vault contract supports pre-approval up to a size, fee cap, daily count and expiry. The deployed #530 vault requires an exact owner signature for each reduction.
- **There is a dead-man switch, run by the Hedera Schedule Service.** The Executor must check in on time. The vault books its own check with the Schedule Service, so no outside bot or keeper is needed. If the Executor goes quiet, the scheduled call fires and locks the vault to withdraw-only.
- **You can leave at any time.** Revoke the Executor and withdraw the position and tokens with your own key.

[Vault details and testnet receipts](docs/TESTNET_FIXTURE.md)

### Public on testnet, private on mainnet

| Network | Evidence available | How to inspect it |
| --- | --- | --- |
| Hedera testnet | Published proposals, verdicts and settlement records. Each message identifies its publisher. | Open the [proposal and verdict](docs/JUDGE_GUIDE.md) and compare the selected action with the receipt. The model benchmark uses recorded and held-out cases. |
| Hedera mainnet | Tests exercise signature verification and the encrypted record format. A live mainnet publication is pending. | The public reader verifies the commitment signature. The owner needs the separate record key and the matching encrypted file to open the decision. |

The publisher saves the encrypted record locally before broadcast. A disclosure contains the selected payload and its salt so an auditor can verify it against the public commitment. The vault, publisher and consensus timestamp remain visible. [Record signing](packages/decision/trail.mjs) · [Privacy tests](packages/decision/test/trail.test.mjs)

```sh
# Read the published testnet audit for position 530
npm run record -- open 0.0.11720113 14

# Verify an owner disclosure against a configured mainnet record
HEDERA_NETWORK=mainnet npm run record -- verify "$TOPIC_ID" "$SEQUENCE" disclosure.json
```

[`record-store.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/record-store.mjs) · [`record.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/record.mjs)

Operators can enable **Inspect encrypted mainnet records** in the desk’s Activity panel with `MAKERMIND_MAINNET_AUDIT_TOPIC` and `MAKERMIND_MAINNET_AUDIT_EXECUTOR`. It reads up to 25 messages from the public mainnet Mirror Node and checks the topic submit key, payer and signature before displaying a commitment. Supply the record key only to the owner’s local CLI to open a disclosure. Set `HEDERA_NETWORK=mainnet` for that CLI. This reader has been tested with signed fixtures. A funded mainnet deployment is pending.

### How we use Hedera

| Hedera service                         | What it does in MakerMind                                                                                                                                                               | Code and evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Schedule Service** (HIP-1215)        | The vault schedules its own heartbeat check from inside the contract. If the Executor misses a check-in, the scheduled call runs and the vault becomes withdraw-only. No keeper needed. | [`MandateVault.sol` L179](https://github.com/r0bops/MakerMind/blob/main/packages/foundry/contracts/MandateVault.sol#L179) (system contract `0x16b`) · [L243-L273](https://github.com/r0bops/MakerMind/blob/main/packages/foundry/contracts/MandateVault.sol#L243-L273) (heartbeat) · [L506-L524](https://github.com/r0bops/MakerMind/blob/main/packages/foundry/contracts/MandateVault.sol#L506-L524) (booking) · [executed schedule](https://testnet.mirrornode.hedera.com/api/v1/schedules/0.0.11721084) |
| **Smart Contract Service**             | `MandateVault` holds the position and tokens, and enforces exact approvals, the standing mandate and owner-only withdrawal.                                                             | [`MandateVault.sol`](https://github.com/r0bops/MakerMind/blob/main/packages/foundry/contracts/MandateVault.sol) · [vault `0.0.11721019`](https://hashscan.io/testnet/contract/0.0.11721019)                                                                                                                                                                                                                                                                                                                |
| **Consensus Service** (HCS)            | Every proposal, risk verdict, owner approval and execution receipt is a signed message on one topic. Public on testnet; on mainnet only an encrypted record's commitment is published.  | [`trail.mjs` L76](https://github.com/r0bops/MakerMind/blob/main/packages/decision/trail.mjs#L76) (sign and publish) · [L42](https://github.com/r0bops/MakerMind/blob/main/packages/decision/trail.mjs#L42) (encrypt) · [L64](https://github.com/r0bops/MakerMind/blob/main/packages/decision/trail.mjs#L64) (verify a disclosure) · [topic `0.0.11720113`](https://hashscan.io/testnet/topic/0.0.11720113)                                                                                                 |
| **Agent standards** (HCS-10, -11, -14) | Agents exchange proposals and verdicts as HCS-10 messages. Each agent has an HCS-14 identifier linked to an HCS-11 profile.                                                             | [`testnet-identity.mjs` L17-L31](https://github.com/r0bops/MakerMind/blob/main/packages/decision/testnet-identity.mjs#L17-L31)                                                                                                                                                                                                                                                                                                                                                                             |
| **Token Service** (HTS)                | The SaucerSwap position is an HTS NFT and the pool tokens are HTS tokens. The vault associates them through the HTS system contract.                                                    | [`MandateVault.sol` L178](https://github.com/r0bops/MakerMind/blob/main/packages/foundry/contracts/MandateVault.sol#L178) · [L275](https://github.com/r0bops/MakerMind/blob/main/packages/foundry/contracts/MandateVault.sol#L275)                                                                                                                                                                                                                                                                         |
| **x402 payments in HBAR**              | The Analyst pays data agents per reading, inside a daily budget.                                                                                                                        | [`signal-service.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/signal-service.mjs) · [payment evidence](docs/X402_SIGNAL.md)                                                                                                                                                                                                                                                                                                                                                       |

### Agent identity

The three testnet agents below have on-chain identities using the **HCS-14** agent identity standard. MakerMind does not use ERC-8004.

| Agent            | Account                                                            | Public profile (HCS-11)                                          | What it signs                                                                                               |
| ---------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Analyst**      | [`0.0.11720934`](https://hashscan.io/testnet/account/0.0.11720934) | [`0.0.11758207`](https://hashscan.io/testnet/topic/0.0.11758207) | Its proposals, on the agents' HCS-10 topic [`0.0.11720942`](https://hashscan.io/testnet/topic/0.0.11720942) |
| **Risk Officer** | [`0.0.11720937`](https://hashscan.io/testnet/account/0.0.11720937) | [`0.0.11758210`](https://hashscan.io/testnet/topic/0.0.11758210) | Its verdicts, on the same topic                                                                             |
| **Executor**     | [`0.0.11719995`](https://hashscan.io/testnet/account/0.0.11719995) | [`0.0.11720880`](https://hashscan.io/testnet/topic/0.0.11720880) | The decision record and the transactions it submits                                                         |

An HCS-14 ID contains the agent's public key and its Hedera account. The account points to a profile that only that key can write. So anyone can start from a message on Hedera, see which account paid for and signed it, and confirm which agent that is. In the recorded run, the Analyst proposed a 60% reduction and the Risk Officer vetoed it under a 30% limit, each from its own account with its own key.

Check all three with no keys:

```sh
node packages/decision/testnet-identity.mjs verify-agent 'uaid:did:zQ3shZaLrE4PcJJLEgDkDempGjE6xVsrYFFrnTwUxVe4FQV9Y;uid=0.0.11720934;registry=makermind;nativeId=hedera:testnet:0.0.11720934'
node packages/decision/testnet-identity.mjs verify-agent 'uaid:did:zQ3shThbGntRuBKzusyA8NphjkfVeVYP9yLsHZwmWHfhRqVad;uid=0.0.11720937;registry=makermind;nativeId=hedera:testnet:0.0.11720937'
node packages/decision/testnet-identity.mjs verify 'uaid:did:zQ3shsP37V8UT9A6MzbufNYXZQJTk81mzEkJCDaJjFNXojQMq;uid=0.0.11719995;registry=makermind;nativeId=hedera:testnet:0.0.11719995'
```

The live Analyst and Risk Officer sign their own proposals and verdicts on the HCS-10 connection. The Executor signs the separate decision audit records on topic `0.0.11720113`. For position #493, compare the proposal, Risk Officer approval and Executor receipt. [Analyst proposal](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/3) · [Risk Officer verdict](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/4) · [Executor audit receipt](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/10)

[`testnet-identity.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/testnet-identity.mjs) · [`coordination.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/coordination.mjs) · [recorded identities](packages/decision/fixtures/hedera-live-agent-identities.json) · [tests](https://github.com/r0bops/MakerMind/blob/main/packages/decision/test/identity.test.mjs)

#### Hedera mainnet agent conversation

On Hedera mainnet, two separately keyed accounts published paper decision **25**. The Analyst proposed **HOLD**. The Risk Officer replied to that proposal with **VETO** because the scenario price was stale. Both HCS submissions reached consensus. The paper desk made no trade. [Mainnet conversation topic 0.0.10979658](https://hashscan.io/mainnet/topic/0.0.10979658)

| Agent | Mainnet account | HCS message | Mainnet transaction |
| --- | --- | --- | --- |
| Analyst | [0.0.10979647](https://hashscan.io/mainnet/account/0.0.10979647) | [#1 · HOLD proposal](https://mainnet-public.mirrornode.hedera.com/api/v1/topics/0.0.10979658/messages/1) | [Proposal receipt](https://hashscan.io/mainnet/transaction/0.0.10979647-1796574839-895421775) |
| Risk Officer | [0.0.10979659](https://hashscan.io/mainnet/account/0.0.10979659) | [#2 · VETO replying to #1](https://mainnet-public.mirrornode.hedera.com/api/v1/topics/0.0.10979658/messages/2) | [Verdict receipt](https://hashscan.io/mainnet/transaction/0.0.10979659-1796574843-706283870) |

## Backtest results

We replayed two real events with recorded prices. Each portfolio starts at 10,000. Fills are simulated.

**USDC depeg, March 2023**

| Portfolio             | Worst point |  Final |
| --------------------- | ----------: | -----: |
| Hold the tokens       |       9,365 |  9,996 |
| Fixed-range LP        |       8,815 | 10,140 |
| Rule-based rebalancer |       9,095 | 10,999 |
| **MakerMind**         |   **9,756** | 10,007 |

MakerMind pulled the money out hours before the pool price broke, so its worst loss was 2.4% against 11.8% for the fixed range. It did not finish highest, and three things about this run matter when reading the final column:

- **The peg came back. It does not always.** USDC recovered within days, which rewards whoever stayed in. Had it kept falling, the portfolios still in the pool would have been left holding the failing coin, with losses far beyond the 11.8% shown. A final-value table cannot show that risk, which is why we lead with the worst point.
- **The desk stays out after its exit in this run.** In practice the same agents can decide to put liquidity back once the peg holds, as they do in the HIMS run below. That would let the desk earn the recovery fees as well.
- **The rule-based result depends on a generous fee assumption.** Its lead comes from 3,094 of modelled fee income. With a lower share of pool fees it finishes at 8,331, below every other portfolio.

**HIMS stock-token squeeze, August 2026**

| Portfolio             | Worst point |      Final |
| --------------------- | ----------: | ---------: |
| Hold the tokens       |       9,747 |      9,898 |
| Fixed-range LP        |       9,799 |     10,230 |
| Rule-based rebalancer |       5,864 |      6,189 |
| **MakerMind**         |       9,799 | **10,297** |

The desk withdrew half before the squeeze, sold into the spike, refused to buy back in at the top, and re-entered once the price settled. The rule-based rebalancer chased the price and lost 38%.

[Method and data](docs/HISTORICAL_BACKTEST.md) · [Recorded market data](data/README.md)

## Try it

You need Node.js 24 and npm. No wallet, database, API key or gas is needed for anything in this section. Everything runs on testnets with tokens issued by the team. Backtest fills are simulated, and the desk labels on screen whether it is showing verified testnet data or a simulation.

```sh
git clone https://github.com/r0bops/MakerMind.git
cd MakerMind
npm install
npm run next:dev
```

Then open:

| Page                                                   | What you see                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `http://localhost:3000/demo`                           | Recorded Hedera receipts and a link to the wallet-free live decision on the desk. |
| `http://localhost:3000/desk?mode=hims`                 | The HIMS squeeze backtest. Press Play.                                            |
| `http://localhost:3000/desk?mode=depeg`                | The USDC depeg backtest.                                                          |
| `http://localhost:3000/desk?mode=live&source=verified` | The live desk, reading the funded testnet positions.                              |
| `http://localhost:3000/desk?manage=vault`              | Owner controls inside the desk. Signing requires the vault owner.                 |

Run the decision engine and the tests from the terminal:

```sh
npm run replay          # score a position against holding in two scenarios
npm run replay:depeg    # staged exits against a fixed position and holding
npm run replay:risk     # see where the Risk Officer changes the outcome
npm test                # decision engine tests
npm run foundry:test    # vault contract tests (needs Foundry)
```

<details>
<summary>Other ways to run it: Scaffold HBAR template, Docker</summary>

MakerMind is packaged as a [Scaffold HBAR](https://docs.hedera.com/solutions/tools/scaffold-hbar) template:

```sh
npx --yes scaffold-hbar@1.1.1 makermind \
  --template 'r0bops/MakerMind#main' --yes \
  --frontend nextjs-app --solidity-framework foundry \
  --network testnet --package-manager npm --skip-hedera-skills
cd makermind
npm run setup:browser
# Open http://127.0.0.1:4186/ and select Check wallets and continue.
# Optional checks in another terminal:
npm run replay
npm run foundry:test
npm run next:dev
```

Select **Explore demo desk** to open the historical USDC depeg replay without a wallet or API key. Use **Next agent decision** to jump to a proposal. Choose **Set up my desk** to use your own accounts. A private browser cookie remembers this desk on the same local setup URL. Another browser or private window starts with an empty setup. To reuse the wallet addresses from an older installation, choose **Import wallet** and select its local `.makermind/operator.json`. Wallet setup also offers **Try read-only example** for a live recommendation using the public testnet demo owner. This requires no wallet, signup, or faucet and leaves your saved profile untouched. In **Operator setup**, the testnet starter can also use your own public owner account with an empty agent field or an agent EVM address awaiting activation. It reads the actual owner balance and labels the agent status. Custom modules and mainnet runs require an indexed agent account.

**Verify an execution.** Open **View testnet receipt** from setup, or **Recorded testnet execution** from the replay. Follow the Analyst proposal, Risk Officer verdict, owner approval and executor transaction for position #493. **Check public receipts** reads the Hedera testnet Mirror Node and compares the transaction and HCS receipt with the recorded settlement.

**Try the reserve rule.** After checking a funded agent wallet, select **Adjust reserve rule** on the Risk Officer card. **Try a veto** previews a reserve 1 HBAR above the observed balance. **Restore saved reserve** discards that edit. **Save agents and open desk** reads the wallets again and runs the selected agents with the new reserve.

For a mainnet pilot, select **Mainnet** in Wallet setup and enter your own Hedera owner, restricted executor and Ethereum owner wallet. The scaffold resolves the Hedera aliases and saves the public settings locally. To use this browser profile with unsigned setup and audit commands, export the `MAKERMIND_OPERATOR_DIR` shown in **Configure agents → Advanced settings**, then use `--operator`. [Mainnet operator guide](docs/MAINNET_OPERATOR.md#configure-your-own-accounts-in-the-scaffold)

After checking the wallets, browser setup opens **Configure agents** to choose a model independently for the Analyst and Risk Officer. The built-in position check and reserve policy run without API keys. The position check holds when there is no actionable quote and escalates a failed custody lookup. Choose a preset or **Connect API key** in either role card. The provider list groups model providers, hosted inference services and gateways, and local or custom endpoints. Paste the key, confirm its provider and enter the provider’s model ID. Recognizable prefixes suggest a provider locally. For an unlisted gateway or a local model server, choose **Custom API endpoint** or **Local model server**, select OpenAI Chat Completions or Anthropic Messages, and enter the full inference URL. Select the key header your service requires. An unauthenticated local endpoint may leave the key blank. Other API protocols can use a custom agent module. Browser-entered keys are stored in the private `.env.providers` file for that browser profile. The CLI can also read credentials from the project environment. Roles can share a provider key or use separate credentials. Saving runs each selected model with public desk context. Set the minimum agent HBAR reserve, optional testnet custody account to observe, and simulated fee per Quant replay exit. **Save agents and open desk** runs the selected modules and opens the website’s 3D desk at `http://127.0.0.1:4186/desk`. **My desk** shows your account balances and agent decisions. **Market price** reads the public reference feed. **USDC depeg** and **HIMS squeeze** open recorded scenarios with playback controls. The first visit compiles the dashboard locally. The executor is disabled. A custom risk module exports `review({ network, owner, agent, desk, proposal })` and returns `{ verdict, reason }`, with a verdict of `PASS`, `VETO`, or `ESCALATE`. The result page displays its action and reason, or an error you can correct and retry. Refreshing the result page only checks the existing run. For the terminal wizard, use `npm run setup:operator`. Both accept a network (testnet by default), your public owner wallet, your agent’s public Hedera account, and a JavaScript module. You can enter a Hedera account ID or EVM address. For a numeric Hedera account ID (0.0.…), choose **Create a testnet account on Hedera** and enter the public ID from the portal into **Agent account**. To generate an EVM address (0x…) and backup locally, choose **Generate EVM wallet**. Choose a backup password and select **Download keystore and use address**. Keep the encrypted JSON and password so you can restore the wallet. Testnet funding is optional for the starter. Use the faucet link under **Optional testnet funding** if you want to activate the agent address. The [official Hedera faucet](https://portal.hedera.com/faucet) opens in your browser with the public EVM address filled in. Review the recipient and claim there. If Hedera cannot verify eligibility, you can use a separate [portal-created testnet account](https://portal.hedera.com/register/) and enter its public account ID in setup. Custom runs that require account activation can stay open on the funding screen to resume when the Mirror Node indexes the account. The operator completes the faucet claim on Hedera’s site. Existing accounts can be entered directly. [Hedera auto account creation](https://docs.hedera.com/learn/core-concepts/accounts/auto-account-creation)

On a saved Hedera mainnet desk, **Paper trading → Run agents** runs two hypothetical ETH headlines and a stale-price scenario in a browser-local simulation using the owner’s available USDC and WETH and a SaucerSwap opening price. Each headline applies a modeled move to a fresh WETH/USDC pool observation. Watch the roles light up as the desk receives each result, or choose one scenario to inspect the Analyst’s proposal, Quant scores, Risk Officer verdict and simulated fill. The desk compares the resulting inventory with holding the opening balances. Resetting takes a new snapshot. Paper steps require no signatures or LP deposit. Configured hosted models can use API credits. The **Mainnet conversation** panel can publish a completed paper proposal and its risk reply under two dedicated Hedera accounts. Once verified, click an agent for its account and open either message for its consensus record and transaction. [Mainnet conversation setup](docs/MAINNET_OPERATOR.md#record-a-paper-decision-on-hedera-mainnet)

Re-run setup to change the browser profile under the ignored `.makermind/browsers/` directory. The CLI defaults to `.makermind/operator.json`. Your module exports `propose({ network, owner, agent })` and returns `{ action, reason }`. Each account includes its ID, EVM address, tinybar balance, observation time and Mirror Node source. Use `.env` for any API credentials your module needs.

`npm run agent:run` reads the two accounts and prints your agent’s recommendation. The starter shows both HBAR balances when the agent is active and checks the testnet owner wallet for directly held SaucerSwap V2 position NFTs. Its HOLD is an account-readiness result. **Run LP decision replay** evaluates the historical USDC depeg policy on simulated liquidity and compares the ending values with holding tokens or keeping the LP unchanged. Vault deployment, delegation and transaction submission are separate operator actions. The hosted judge desk continues to use the team’s demo configuration.

If you generated it with `--skip-install`, run `npm install` at the project root first. [Release notes](docs/SCAFFOLD_HBAR_RELEASE.md)

Docker starts the dashboard together with PostgreSQL, which the desk uses for its working state:

```sh
npm run compose:up      # dashboard at http://127.0.0.1:3107
npm run compose:down
```

Wallet pairing with HashPack needs `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID`. See [`.env.example`](.env.example) and the [dashboard setup](docs/OWNER_DASHBOARD.md).

</details>

## Check our claims

These commands only read public data. They use no private keys.

```sh
# The recorded depeg run on Hedera testnet: price checkpoints, owner approvals,
# risk verdicts and both settled exits
node packages/decision/testnet-depeg-proof.mjs \
  packages/decision/fixtures/hedera-depeg-desk-run.json \
  packages/decision/fixtures/hedera-depeg-market-run.json

# The spot hedge, and the x402 data purchase
node packages/decision/testnet-hedge.mjs verify packages/decision/fixtures/hedera-spot-hedge-run.json
node packages/decision/testnet-signal-purchase.mjs verify packages/decision/fixtures/hedera-x402-signal-run.json

# The funded positions on both testnets, with totals
node packages/decision/reproduce-funded-desk.mjs

# The live TSLA reference and Uniswap quote.
# Exits with code 2 when the answer is HOLD. That is expected while the market is closed.
npm run rwa:report

# The LayerZero transfers between the bridge vaults on Hedera, Robinhood Chain and Sepolia.
# Needs RPCs that serve past state.
MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org \
  MAKERMIND_SEPOLIA_RPC_URL=https://sepolia.gateway.tenderly.co npm run bridge:verify

# Our v4 mint and our maths, checked against the official Uniswap SDKs
npm run uniswap:sdk-check

# An executable quote from the Uniswap Trading API (needs UNISWAP_API_KEY)
npm run uniswap:quote

# The Quant's scoring code still reproduces the recorded scores
npm run verify:scoring
npm run verify:hedera-scores --prefix packages/decision docs/evidence/hedera-fresh-decision-2026-12-05.json
```

## What is in the repo

```
packages/
  foundry/     MandateVault and the bridge vault (Solidity), with tests
  decision/    scoring, risk rules, backtests, executor and verification scripts
  dashboard/   Next.js app: /demo, /desk, /desk/wallet
data/          recorded market data for the two backtests
docs/          design notes, testnet receipts and evidence
```

Built with Solidity and Foundry, Node.js, Next.js and React, PostgreSQL, the Hiero SDK, ethers, the x402 Hedera packages, WalletConnect and LayerZero V2. Hedera services used: the Schedule Service for the vault's heartbeat (HIP-1215), the Smart Contract Service, the Consensus Service for the decision record, the Token Service, and x402 payments in HBAR. See [How we use Hedera](#how-we-use-hedera).

The repo includes Uniswap's MIT-licensed [`swap-integration` skill](.agents/skills/swap-integration/SKILL.md) from [`uniswap-ai`](https://github.com/Uniswap/uniswap-ai/tree/bff480cf461706e7087c04492b10140b6656ec23/packages/plugins/uniswap-trading/skills/swap-integration), unchanged. The bridge work cites Scaffold HBAR's [LayerZero HTS connector](https://github.com/hedera-dev/scaffold-hbar/blob/9bda040d6ba377766696e3c96c7b98e893dfacee/packages/foundry/contracts/layerzero/hts/HTSConnector.sol) for the bridge work. The depeg price data comes from recorded Kraken trades. [Technical stack](docs/TECH_STACK.md)

## Read more

- **Demo:** [wallet-free walkthrough](https://makermind.fullmetal.finance/demo) · [demo flow and screens](docs/DEMO_FLOW.md) · [demo spec](docs/DEMO.md) · [submission checklist](docs/SUBMISSION.md)
- **Decisions:** [live decision evidence](docs/LIVE_DECISION.md) · [market checks and execution guards](docs/LIVE_EXECUTION_GUARDS.md) · [price policy](docs/PRICE_MARK_POLICY.md) · [Risk Officer method](docs/RISK_OFFICER_REPLAY.md)
- **Testnet receipts:** [decision replay and settlement](docs/DECISION_REPLAY.md) · [x402 purchase](docs/X402_SIGNAL.md) · [funded desk report](docs/FUNDED_DESK_REPORT.md) · [evidence index](docs/evidence/README.md)
- **Design:** [technical stack](docs/TECH_STACK.md) · [design decisions](docs/DECISIONS.md) · [vault and heartbeat](docs/TESTNET_FIXTURE.md) · [shared exposure budget](docs/EXPOSURE_BUDGET.md) · [bridge](docs/BRIDGE_TESTNET.md)
- **Venues:** [order book or pool on SaucerSwap](docs/ORDERBOOK_ECONOMICS.md) · [Uniswap on Robinhood Chain](docs/UNISWAP_VENUE_CHECK.md) · [Aqua0 mock](docs/JIT_POLICY.md)
- **Project:** [showcase and demo video](https://ethglobal.com/showcase/makermind-j5orp) · [product requirements](HACKATHON-PRD.md) · [pitch](MakerMind_Pitch.pdf) · [usage measurement](docs/USAGE_METRICS.md) · [tracks and rules](docs/TRACKS.md) · [roadmap](https://github.com/r0bops/MakerMind/issues/1)

## More detail

The longer case for the project: the pitch, what we learned from liquidity providers, what is new, the effect on Hedera, the business and the team.

### The pitch in one minute

| Point | In short |
| --- | --- |
| **Problem** | Liquidity providers lose to anyone faster than them. In 17 large Uniswap v3 pools they earned $199.3M in fees and lost $260.1M to price moves, about $61M worse than simply holding ([Loesch et al.](https://arxiv.org/abs/2111.09192)). Professional desks avoid this with people and models that independent LPs do not have. |
| **Solution** | A market-making desk made of four agents. One proposes, one prices the move against holding, one can veto, and one executes only what the owner's limits allow. The owner keeps custody the whole time. |
| **Proof** | On Hedera testnet the desk proposed, approved and settled a reduction of a funded SaucerSwap position, and the tokens returned to the owner's vault ([five public records](docs/JUDGE_GUIDE.md)). Replayed on the March 2023 USDC depeg, its worst loss was 2.4% against 11.8% for a fixed range. Replayed on the August 2026 HIMS squeeze, it finished at 10,297 while a rule-based rebalancer fell to 6,189 ([method](docs/HISTORICAL_BACKTEST.md)). |
| **Why Hedera** | Hedera is the desk's control plane. The vault uses the Schedule Service to check on the agent by itself and locks to withdraw-only if the agent goes quiet. Every proposal, veto and receipt is an ordered consensus message, at $0.0008 each ([Hedera fees](https://docs.hedera.com/hedera/networks/mainnet/fees)), so a desk can afford to record every decision it makes. |
| **Why now** | Stock markets are moving to round-the-clock hours: Nasdaq's 23/5 trading is scheduled to begin on 6 December 2026 ([Nasdaq](https://www.nasdaq.com/23-5-trading)). Stock tokens already trade all weekend while the route to mint and redeem them is closed ([Robinhood](https://docs.robinhood.com/chain/stock-tokens/)). Someone has to price that gap, and a fixed range cannot. |
| **Market** | Tokenised stocks are a $3.86B market with 5.08M holders ([rwa.xyz](https://app.rwa.xyz/stocks), December 2026). DEXs handle about $3.2T of volume a year ([DeFiLlama](https://defillama.com/dexs)). Stablecoin flows move foreign-exchange pricing measurably: a 1% rise in net inflows widens parity deviations by about 40 basis points ([BIS Working Paper 1340](https://www.bis.org/publ/work1340.htm)). |
| **Business** | 0.5–1% of assets a year, or a share of returns above holding, plus per-decision x402 payments from protocols and other agents. 200 desks averaging $1M is $2M a year before API revenue. |
| **Where we are** | Working on three testnets with funded positions. 17 LP interviews and 2 protocol design partners. No outside users yet; shadow reports for interviewed LPs come next. |

### What liquidity providers told us

Before building, we interviewed **17 independent liquidity providers** who run forex-stablecoin positions of $100k to a few million dollars. The interviews are confidential, so the findings below are anonymised. Four problems came up again and again:

1. **Fixed rules make the losses worse.** Static ranges and scheduled rebalances react late and predictably, and arbitrageurs profit from exactly that.
2. **No desk-grade risk models.** Professional desks price inventory, volatility and tail risk. These LPs carry the same risks without the models.
3. **Nobody to watch the market.** Running liquidity well takes attention around the clock, and they have no quant or operations team.
4. **Capital stuck in one place.** Liquidity sits in one pool and cannot follow the trading to a better venue.

Each one maps to something we built: paid warning signals, a Quant that scores every move against simply holding, agents that run without the owner present, and one desk across two venues on three chains.

The published evidence agrees. In 17 large Uniswap v3 pools, LPs earned $199.3M in fees and lost $260.1M to impermanent loss, leaving them about $61M worse off than holding ([Loesch et al., 2021](https://arxiv.org/abs/2111.09192)). On Hedera, SaucerSwap's own order-book review reported that across 25 days of two-sided quoting the book's market maker received no outside fills ([governance forum, July 2026](https://gov.saucerswap.finance/t/saucerswap-v3-order-book-calibration-contract-migration-market-set-and-fee-configuration/385)).

**Where validation stands today.** We keep four counts apart and do not round any of them up:

| Stage | Count |
| --- | ---: |
| Discovery interviews with independent LPs | 17 |
| Protocol design partners (Aqua0 and one confidential partner) | 2 |
| Outside LPs who have run the product | 0 |
| Paying users | 0 |

Interviews show the problem is real. They are not yet proof that people will use the product. The next step is a free shadow report for interviewed LPs, which shows what the desk would have done with their own position against what they did and against holding. [Validation plan and milestones](HACKATHON-PRD.md#8-validation-strategy) · [how we count usage](docs/USAGE_METRICS.md)

### What is new

Six things here are, as far as we can find, not done elsewhere on Hedera, and the first is not done on any chain we know of.

| | What is new | Where to check it |
| --- | --- | --- |
| 1 | **A kill switch the network enforces.** The vault schedules its own check on the agent through HIP-1215. If the Executor misses a check-in, the scheduled call runs and the vault becomes withdraw-only. Nobody has to run a keeper, including us. | [`MandateVault.sol` L509-L511](https://github.com/r0bops/MakerMind/blob/main/packages/foundry/contracts/MandateVault.sol#L509-L511) · [executed schedules on testnet](docs/TESTNET_FIXTURE.md) |
| 2 | **Hedera as the control plane for other chains.** Moves on Robinhood Chain and Ethereum are proposed, risk-checked and recorded on Hedera before anything is signed there. | [`coordination.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/coordination.mjs) · [bridge](docs/BRIDGE_TESTNET.md) |
| 3 | **A veto is a public, ordered event.** The Analyst and Risk Officer argue over HCS-10 from separate accounts, so a refusal is on the record with a consensus timestamp, the same as an approval. | [`testnet-coordination.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/testnet-coordination.mjs) · [recorded escalation](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/15) |
| 4 | **The record keeps what the desk chose not to do.** Each decision stores the rejected alternatives and their scores against holding, not only the action taken. | [`build-hedera-hold.mjs` L122](https://github.com/r0bops/MakerMind/blob/main/packages/decision/build-hedera-hold.mjs#L122) · [`hedera-score-record.mjs` L77-L80](https://github.com/r0bops/MakerMind/blob/main/packages/decision/hedera-score-record.mjs#L77-L80) |
| 5 | **Verifiable and private at once.** On mainnet the record is encrypted with the owner's key and Hedera holds a signed commitment. The owner can disclose one decision to an auditor without publishing the strategy. | [`record-store.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/record-store.mjs) · [`mainnet-audit.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/mainnet-audit.mjs) |
| 6 | **Agents that pay for their own information.** The Analyst buys each warning signal over x402 in HBAR, inside a daily budget the owner sets. | [`signal-budget.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/signal-budget.mjs) · [purchase receipt](docs/X402_SIGNAL.md) |

It also plugs into what Hedera already has. SaucerSwap is the venue, HTS holds the position, the agent standards (HCS-10, -11, -14) give each agent an identity other agents can address, and the whole desk is a [Scaffold HBAR](https://docs.hedera.com/solutions/tools/scaffold-hbar) template that anyone can start with one command.

### How it compares with existing products

| Product | What it is | What MakerMind adds |
| --- | --- | --- |
| [ICHI vaults on SaucerSwap](https://www.saucerswap.finance/blog/saucerswap-enhancing-v2-with-autopools) (Auto Pools, since 2024) | Rule-based single-token vaults on Hedera | A test against holding before every move, a separate risk agent with a veto, and limits the owner sets |
| [Yieldera](https://ethglobal.com/showcase/yieldera-kavd6) (ETHOnline 2025 project) | An AI agent that rebalances SaucerSwap positions | Separation of duties across four agents, more than one venue, and a public record of rejected alternatives |
| Arrakis, Gamma and other liquidity managers | Fixed strategies run by the manager, who holds the funds | You keep custody, and the vault enforces your limits on-chain |
| Professional market-making desks | Closed and institutional | The same division of roles, open source, for a $100k position |

We have not found another product, on Hedera or elsewhere, in which a vault schedules its own check on the agent and locks itself to withdraw-only when the agent goes quiet. [Full landscape and sources](HACKATHON-PRD.md#5-innovation--differentiation)

### How it meets the Smartest DeFi Agent brief

| The brief asks for | Where MakerMind shows it |
| --- | --- |
| An agent that chooses and executes a DeFi action on Hedera | A settled reduction of a SaucerSwap position: [judge guide](docs/JUDGE_GUIDE.md) |
| The market input | Live reference price and executable quote, pinned to a block: [live decision](docs/LIVE_DECISION.md) |
| The alternatives considered | Quant-scored candidates, including the rejected ones: [how the desk decides](#how-the-desk-decides) |
| The risk decision | A deterministic gate plus a separate AI Risk Officer with a veto: [method](docs/RISK_OFFICER_REPLAY.md) |
| The resulting transaction | Executor receipt on HashScan, checked back against the chain: [decision replay](docs/DECISION_REPLAY.md) |
| Spending limits and owner approval | `MandateVault` exact-terms approval and standing mandate: [you keep control](#you-keep-control-of-the-money) |
| Decision records on HCS, agent coordination, on-chain identity | [How we use Hedera](#how-we-use-hedera) · [agent identity](#agent-identity) |
| x402 data payments | [x402 purchase](docs/X402_SIGNAL.md) |

### What MakerMind means for Hedera

The desk's control plane lives on Hedera even when the liquidity is on another chain. Decisions about Uniswap positions on Robinhood Chain and Ethereum are still proposed, risk-checked and recorded on Hedera.

| What grows | How | Status |
| --- | --- | --- |
| **Accounts** | Each desk is an owner plus an Analyst, a Risk Officer, an Executor and a payment wallet, each with its own account and topics | Built. The hosted demo shares one agent team across desks |
| **Transactions** | Each decision cycle writes about four consensus messages, plus heartbeats, x402 payments and vault calls | Built and measured on testnet |
| **Locked value** | Target LPs deploy $100k to a few million dollars. SaucerSwap holds about $17M ([DeFiLlama](https://defillama.com/protocol/saucerswap), December 2026), so a single $1M desk with a quarter on SaucerSwap adds about 1.5% | Projection |
| **New audiences** | Uniswap and Robinhood Chain LPs get a Hedera account for approvals and the audit trail | Designed. The demo creates a browser wallet instead |
| **Developers** | `npx scaffold-hbar` with this template starts a new agent team with its own accounts and topics | Built and published |

**Measured so far.** 31 Hedera testnet transactions between 3 and 6 December 2026: 25 consensus messages, 4 vault and position operations and 2 x402 purchases, all from team accounts. Run `node packages/decision/measure-testnet-usage.mjs` to reproduce the count. No independent user activity has been measured yet.

**Projected, with the assumptions shown.** At one decision cycle every five minutes, a desk produces roughly 1,500 Hedera transactions a day. Fifty desks would mean about 100,000 transactions a day and about $12.5M deployed on Hedera venues; two hundred would mean about 400,000 a day and $50M. These are forecasts, not results. [Mechanisms and the full projection](HACKATHON-PRD.md#4-hedera-network-impact)

### Business model and what comes next

| Part | In short |
| --- | --- |
| **Customers** | Independent LPs with $100k to a few million dollars deployed. Bootstrapped protocols and treasuries that need depth. Providers of just-in-time and intent liquidity. |
| **Problem** | Fixed-rule strategies lose to arbitrageurs. Independent LPs have no desk-grade models or staff. Capital stuck on one venue earns less. |
| **Value** | A market-making desk for LPs who cannot afford one. It decides where, when and how much, inside your limits, with every decision on a record you can check. |
| **Solution** | A desk bound by an on-chain mandate. A Quant that scores every move against holding, and a Risk Officer that can veto. One engine across pools and order books on several chains. |
| **Revenue** | LPs pay 0.5–1% of assets a year, or a share of returns above holding. Protocols and agents pay per decision over x402, or a monthly licence. Treasury market-making retainers. |
| **Costs** | Model inference, paid data, network fees ($0.0008 per consensus message), infrastructure, calibration time and security audits. |
| **Channels** | Interviewed LPs, through free shadow reports. Protocol partners. SaucerSwap's market-maker programme and governance forum. The open-source template. |
| **Key metrics** | Assets under mandate, return against holding, veto rate, decisions sold, churn, and monthly active Hedera accounts. |
| **Advantage** | Quant and risk expertise from Fullmetal Finance, calibration data from design partners, and what 17 LP interviews taught us. |

**Size of the opportunity.** DEXs handle about $3.2T of volume a year and tokenised stocks are a $3.86B market ([rwa.xyz](https://app.rwa.xyz/stocks), December 2026). Bottom-up, 200 desks averaging $1M at 1% is $2M a year before API revenue.

**Roadmap.**

| When | What ships | How we learn from the market |
| --- | --- | --- |
| Months 1–2 | Shadow mode with ten interviewed LPs. The pricing policy API for Aqua0 on testnet. A pilot desk with Fullmetal Finance. Application to SaucerSwap's market-maker programme. | Each LP sees the desk's choices against their own and against holding, and we calibrate on their real fills. |
| Months 3–6 | A guarded mainnet pilot with capped mandates, forex stablecoins first and stock tokens after. SaucerSwap order-book quoting. A security audit of `MandateVault`. | Capped real deposits. Target: three fee-paying mandates by month 3. |
| Months 6–12 | The intelligence API open to protocols and solvers, paid per decision over x402. 200 mandates. Ethereum and Base. | Monthly growth and churn, reported with the counting rules in [usage measurement](docs/USAGE_METRICS.md). |

Mainnet is not a rewrite. The mainnet operator, the encrypted record and wallet-role setup are already in the repo: [mainnet operator](docs/MAINNET_OPERATOR.md).

### The team and how we worked

| | Role | Owns |
| --- | --- | --- |
| **Adrija Chakravorty** | Product lead, quantitative risk. Founder of Fullmetal Finance. | Scope, the Quant engine, Risk Officer policy, backtests, the desk and onboarding experience, validation and the pitch |
| **Robert Lopez** | Engineering and DevOps lead. Works in blockchain DevOps professionally. | Architecture, the vault and scheduling, venue adapters, the agents, x402, tests, CI and deployment |

- **Both of us built it.** Each lead owned an area and had the final say there, and both of us wrote code across the project.
- **Interfaces first.** The Quant-to-agent schema and the vault interface were fixed early, so both of us could build in parallel.
- **Decisions written down.** Scope cuts and technical choices are logged with their reasons in [design decisions](docs/DECISIONS.md).
- **Humans own what touches funds.** AI coding agents wrote much of the dashboard and adapter code. We wrote and reviewed the vault, the risk rules and the Quant model ourselves.
- **Checked on every change.** 269 commits over the build, with decision tests against PostgreSQL, the vault's Foundry tests and the template check running in CI.

[Go-to-market](HACKATHON-PRD.md#9-go-to-market-strategy) · [full roadmap](https://github.com/r0bops/MakerMind/issues/1) · [validation milestones](HACKATHON-PRD.md#8-validation-strategy)

### What the first version includes, and why

We had 72 hours, so each piece had to earn its place. The rule was: build what an LP must be able to trust before they would delegate anything.

| In the first version | Why we chose it |
| --- | --- |
| A vault with exact-terms approval, a standing mandate and owner-only withdrawal | Interviewed LPs would not hand over custody. Limits have to be enforced by the contract, not promised by us. |
| The heartbeat kill switch | The first question about any agent is what happens when it breaks. |
| Four separate agents with their own accounts | One model deciding and executing is the failure LPs fear most. |
| A Quant that scores every move against holding | LPs judge themselves against holding, so the desk must too. Doing nothing is always on the menu. |
| A public record of every decision, including refusals | An LP who was not watching needs to see why the desk acted or did not. |
| Two venues on three chains | "Capital stuck in one place" was one of the four problems LPs raised. |
| Two replays on real events | A live testnet cannot show a crisis on demand. Recorded prices can. |

Left out on purpose: the SaucerSwap order book (its API was not available on testnet during the build), selling the desk's pricing policy over x402 (it runs locally and is not yet sold), and one agent team per desk on the hosted demo (it shares one team). [Design decisions](docs/DECISIONS.md)

### Pilot and model providers

- **Pilot.** The first pilot desk is planned with Fullmetal Finance, the firm founded by MakerMind's product lead. It has not started yet.
- **Quant model providers.** The data agents are meant to be run by specialist quant teams and paid per reading over x402. Fullmetal Finance supplies the first models; in the demo the team runs the signal service itself. Contacts at Flowdesk and Galaxy Digital have shown interest in supplying models as x402 agents.

### Questions we expect

**What can the agents actually do with my money?** Only what the vault allows. The Executor can submit the exact terms you approved, or a move inside a standing mandate you signed with a size, frequency and expiry. It cannot send tokens anywhere except back to the vault, and only you can withdraw. [You keep control of the money](#you-keep-control-of-the-money)

**What happens if a model is wrong?** A wrong proposal still has to pass the Quant's score against holding, a deterministic rule check that no model can override, and a separately prompted Risk Officer. If the models disagree, the desk escalates to you and does nothing. If the agent stops responding, the vault locks to withdraw-only by itself.

**Why does this need a blockchain, and why Hedera?** The money and the venues are already on-chain, and delegating bounded authority over self-custodied funds needs limits that a contract enforces. Hedera adds two things we could not get elsewhere in one place: a contract that can schedule its own future call, and consensus-ordered messages cheap enough to record every decision.

**Did you pick backtests that flatter you?** We picked two real events and report where the desk did not win. In the depeg replay MakerMind had the smallest worst-case loss but did not finish highest, and the README says why. Fills are simulated and labelled as such. [Backtest results](#backtest-results)

**Is this live with real users?** No. It runs on three testnets with funded positions and team accounts. We have 17 discovery interviews and two protocol design partners, and no outside user has run a desk yet. [What liquidity providers told us](#what-liquidity-providers-told-us)

**How is this different from a managed vault?** A managed vault holds your funds and follows its manager's strategy. Here you hold the funds, set the goals and limits yourself, and can read the reason for every action. [What makes MakerMind different](#what-makes-makermind-different)

**How does it make money?** A yearly fee on assets or a share of returns above holding for LPs, and per-decision payments from protocols and agents that buy the desk's pricing and risk policy. [Business model](#business-model-and-what-comes-next)
