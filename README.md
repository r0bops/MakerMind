# MakerMind

MakerMind is a multi-agent market making desk with custom goals and controls for independent LPs and bootstrapped DeFi protocols.

You put your tokens in a vault, and your agent desk rebalances them on its own on SaucerSwap and Uniswap, across Hedera, Robinhood Chain and Ethereum, to meet your personal goals. The desk gets ahead of risk using outside data it buys from data agents with x402 payments. Your dedicated agent team then decides whether to keep a position, shrink it, move it to another venue, hedge it, or pull the liquidity before disaster strikes.

It is built for the markets where a late reaction costs the most: **stablecoins, forex and tokenised stocks**.

- **Why a team of agents?** So that no single model can move your money. One agent proposes, fixed maths scores the options, a separate risk officer can veto, and a restricted executor carries it out.
- **Why store every decision?** So you can check afterwards what the desk saw, what it chose and why. Every proposal, veto, approval and receipt goes to a public Hedera record, including the times it chose to do nothing.
- **Why give agents an identity?** So every message is signed by a known agent with its own key and its own narrow permissions, and anyone can verify who said what.

![The MakerMind desk running on SaucerSwap and Uniswap across three chains](docs/images/desk-live.png)

_The live desk in simulation mode. Left: the price and the liquidity in each of the three markets. Centre: the agents and the Hedera record. Right: one pass of the desk. The Analyst pays for a volatility forecast over x402, the Risk Officer vetoes a 100% withdrawal as too large, and a 60% withdrawal is approved inside the owner's guardrail._

Built for ETHGlobal Agentic Markets. Tracks: **Hedera · Smartest DeFi Agent** and **Uniswap Foundation · Build with Uniswap**.

## The problem

Providing liquidity is a lot like selling an option. You earn fees while the price stays put, and you lose against simply holding the tokens when it moves. In three markets the moves are sudden and the losses are large:

| Market               | What goes wrong for a liquidity provider                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| **Stablecoins**      | A depeg. The pool hands you the failing coin all the way down.                                         |
| **Forex**            | Rates jump on central bank news and at the weekend, while a fixed range sits still.                    |
| **Tokenised stocks** | The stock market closes but the token keeps trading. Squeezes and gaps happen when nobody is watching. |

A professional market-making desk handles this by adjusting all day. It widens a range, pulls capital before a shock, hedges, and moves money to wherever the trading is. Two groups cannot do that today:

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
| You can see why each action was taken | n/a            | No                  | No                 | **Yes, on a public record**         |

In short: the judgement of a desk, the custody of doing it yourself, and a public record of every call.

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
5. **You can see who said what.** Agents sign their own messages on Hedera (HCS-10), and the Executor has a verifiable Hedera identity (an HCS-14 identifier linked to an HCS-11 profile). Afterwards you can tell whether a bad outcome came from a bad proposal, a missed veto or a failed transaction.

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

Both are on the public record. The desk refusing to trade on a bad price is a result we want to show. [Full write-up](docs/LIVE_DECISION.md)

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

The desk holds a funded testnet position on each of the three chains and reads all three live. One exposure budget covers them all, so moving liquidity from one venue to another can never add up to more risk than you allowed.

On SaucerSwap the desk has two ways to trade, and it picks one for each action:

| Route                     | Sure to fill?          | Cost                            | Used when                                  |
| ------------------------- | ---------------------- | ------------------------------- | ------------------------------------------ |
| Swap on the pool          | Yes                    | Pool fee plus price impact      | The trade is urgent                        |
| Take from the order book  | Yes, if there is depth | Taker fee plus the spread       | The book's price beats the pool after fees |
| Rest an order on the book | No                     | No fee, and it earns the spread | The trade can wait                         |

The Quant puts all three on one scale: expected cost, including the chance a resting order never fills. In calm markets resting an order is cheapest. In fast markets the desk swaps straight away. An exit triggered by a warning never waits on the book. On Robinhood Chain and Ethereum the desk trades through Uniswap pools only. [Order book economics](docs/ORDERBOOK_ECONOMICS.md) · [Moving between venues](docs/VENUE_SHIFT.md)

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
- **A standing mandate is optional.** You can pre-approve routine actions up to a size, a fee cap, a daily count and an expiry. Anything outside it still needs your signature.
- **There is a dead-man switch.** The Executor must check in on a schedule. If it goes quiet, a scheduled Hedera call (HIP-1215) locks the vault to withdraw-only.
- **You can leave at any time.** Revoke the Executor and withdraw the position and tokens with your own key.

[Vault details and testnet receipts](docs/TESTNET_FIXTURE.md)

## Backtest results

We replayed two real events with recorded prices. Each portfolio starts at 10,000. Fills are simulated.

**USDC depeg, March 2023**

| Portfolio             | Worst point |  Final |
| --------------------- | ----------: | -----: |
| Hold the tokens       |       9,365 |  9,996 |
| Fixed-range LP        |       8,815 | 10,140 |
| Rule-based rebalancer |       9,095 | 10,999 |
| **MakerMind**         |   **9,756** | 10,007 |

MakerMind pulled the money out hours before the pool price broke, so its worst loss was 2.4% against 11.8% for the fixed range. It did not finish highest. The peg recovered, and the portfolios that stayed in collected the fees.

**HIMS stock-token squeeze, August 2026**

| Portfolio             | Worst point |      Final |
| --------------------- | ----------: | ---------: |
| Hold the tokens       |       9,747 |      9,898 |
| Fixed-range LP        |       9,799 |     10,230 |
| Rule-based rebalancer |       5,864 |      6,189 |
| **MakerMind**         |       9,799 | **10,297** |

The desk withdrew half before the squeeze, sold into the spike, refused to buy back in at the top, and re-entered once the price settled. The rule-based rebalancer chased the price and lost 38%.

[Method and data](docs/HISTORICAL_BACKTEST.md) · [Recorded market data](data/README.md)

## What is real and what is simulated

All tokens are testnet tokens issued by the team. Nothing here is real money.

| Part                                                       | Status                                                                                         |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Vault contract on Hedera testnet                           | Real. Deployed, with Foundry tests.                                                            |
| SaucerSwap V2 positions held by the vault                  | Real, on Hedera testnet.                                                                       |
| Uniswap v4 TSLA/USDG position on Robinhood Chain testnet   | Real. The desk reads it and quotes against it.                                                 |
| Uniswap v3 WETH position on Ethereum (Sepolia testnet)     | Real. The desk reads it.                                                                       |
| Owner-approved reduction, spot hedge and one x402 purchase | Real. Recorded testnet runs with receipts.                                                     |
| Decision records on Hedera Consensus Service               | Real. [Topic 0.0.11720113](https://hashscan.io/testnet/topic/0.0.11720113)                     |
| Uniswap on Ethereum mainnet                                | Planned. Not in the demo.                                                                      |
| Forex pairs                                                | Not in the demo yet.                                                                           |
| Live prices on the desk and the demo page                  | Real, from live sources.                                                                       |
| The two decisions from 5 December                          | Real decisions (HOLD and ESCALATE). No new trade was settled, because neither called for one.  |
| Fills in the backtests and on the live desk screen         | Simulated, and labelled on screen.                                                             |
| x402 payments inside the desk's live loop                  | Simulated. One real purchase is recorded separately.                                           |
| Moving liquidity between venues                            | The Hedera side is a real settled reduction. The Uniswap side was rehearsed on a local fork.   |
| Order book or pool choice on SaucerSwap                    | Scoring and order tooling are built. No order has been placed on the SaucerSwap book yet.      |
| Standing mandate                                           | Contract and tests are done. The demo vault has none active, so each action needs a signature. |
| Bridge between chains (LayerZero)                          | Contracts, tests and route checks. No public transfer yet.                                     |
| Aqua0 just-in-time liquidity policy                        | Local mock.                                                                                    |

[Evidence index](docs/evidence/README.md) · [Demo flow](docs/DEMO_FLOW.md)

## Try it

You need Node.js 24 and npm. No wallet, database, API key or gas is needed for anything in this section.

```sh
git clone https://github.com/r0bops/MakerMind.git
cd MakerMind
npm install
npm run next:dev
```

Then open:

| Page                                                   | What you see                                                                          |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `http://localhost:3000/demo`                           | The judge path: live price, model votes, risk verdict and Hedera receipts. No wallet. |
| `http://localhost:3000/desk?mode=hims`                 | The HIMS squeeze backtest. Press Play.                                                |
| `http://localhost:3000/desk?mode=depeg`                | The USDC depeg backtest.                                                              |
| `http://localhost:3000/desk?mode=live&source=verified` | The live desk, reading the funded testnet positions.                                  |
| `http://localhost:3000/vault`                          | The owner's vault page. Owner actions need the wallet that controls the vault.        |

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
npm run replay
npm run foundry:test
npm run next:dev
```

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

# The Quant's scoring code still reproduces the recorded scores
npm run verify:scoring
```

## What is in the repo

```
packages/
  foundry/     MandateVault and the bridge vault (Solidity), with tests
  decision/    scoring, risk rules, backtests, executor and verification scripts
  dashboard/   Next.js app: /demo, /desk, /vault
data/          recorded market data for the two backtests
docs/          design notes, testnet receipts and evidence
```

Built with Solidity and Foundry, Node.js, Next.js and React, PostgreSQL, the Hiero SDK, ethers, the x402 Hedera packages, WalletConnect and LayerZero V2. Hedera features used: smart contracts, the Consensus Service for the decision record (HCS-10 messages between agents), scheduled calls for the heartbeat (HIP-1215), and x402 payments in HBAR.

The repo includes Uniswap's MIT-licensed liquidity-planner skill and cites Scaffold HBAR's [LayerZero HTS connector](https://github.com/hedera-dev/scaffold-hbar/blob/9bda040d6ba377766696e3c96c7b98e893dfacee/packages/foundry/contracts/layerzero/hts/HTSConnector.sol) for the bridge work. The depeg price data comes from recorded Kraken trades. [Technical stack](docs/TECH_STACK.md)

## Read more

- **Demo:** [demo flow and screens](docs/DEMO_FLOW.md) · [demo spec](docs/DEMO.md) · [submission checklist](docs/SUBMISSION.md)
- **Decisions:** [live decision evidence](docs/LIVE_DECISION.md) · [market checks and execution guards](docs/LIVE_EXECUTION_GUARDS.md) · [price policy](docs/PRICE_MARK_POLICY.md) · [Risk Officer method](docs/RISK_OFFICER_REPLAY.md)
- **Testnet receipts:** [decision replay and settlement](docs/DECISION_REPLAY.md) · [x402 purchase](docs/X402_SIGNAL.md) · [funded desk report](docs/FUNDED_DESK_REPORT.md) · [evidence index](docs/evidence/README.md)
- **Design:** [technical stack](docs/TECH_STACK.md) · [design decisions](docs/DECISIONS.md) · [vault and heartbeat](docs/TESTNET_FIXTURE.md) · [shared exposure budget](docs/EXPOSURE_BUDGET.md) · [bridge](docs/BRIDGE_TESTNET.md)
- **Venues:** [order book or pool on SaucerSwap](docs/ORDERBOOK_ECONOMICS.md) · [Uniswap on Robinhood Chain](docs/UNISWAP_VENUE_CHECK.md) · [Aqua0 mock](docs/JIT_POLICY.md)
- **Project:** [product requirements](HACKATHON-PRD.md) · [pitch](MakerMind_Pitch.pdf) · [tracks and rules](docs/TRACKS.md) · [roadmap](https://github.com/r0bops/MakerMind/issues/1)
