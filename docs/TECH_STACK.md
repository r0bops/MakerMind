# Technical design and local stack

This is the proposed implementation. The first end-to-end target is a MakerMind decision that manages an owner-authorized SaucerSwap V2 liquidity position on Hedera testnet.

The repository starts from the scaffold-hbar `payments-scheduler` template: a monorepo with a Next.js app and Foundry contracts. The agent workers and PostgreSQL are added alongside it, and Docker Compose runs everything locally. These are layers of one stack, not alternatives.

| Layer | Technology | Runs where |
| --- | --- | --- |
| Contracts | Solidity with Foundry (from the template); `MandateVault` extends the template's `ScheduledVault` | Hedera testnet |
| Dashboard and API | Next.js (from the template), HashPack, Mirror Node | Docker Compose service |
| Decision worker, executor worker | Node.js with Hedera Agent Kit | Two Docker Compose services |
| Operational state | PostgreSQL | Docker Compose service |
| Audit and identity | Hedera Consensus Service; HCS-14 identifiers with HCS-11 profiles | Hedera testnet |

| Component | Planned technology and responsibility |
| --- | --- |
| Dashboard and API | Show owner mandates, approvals, exposure, and performance versus holding. Use HashPack for wallet operations and Hedera Mirror Node data for the decision timeline. |
| Decision worker | Run the Analyst and Risk Officer with a model API and Hedera Agent Kit. A deterministic quant engine compares feasible actions with holding the same assets. The worker can propose, veto, or escalate a move. |
| Executor worker | Recheck the verdict and current mandate, then submit approved operations through the vault and reconcile the results. Give this worker the restricted execution key. |
| Vault and approvals | A Solidity `MandateVault` enforces pool, spending, exposure, and slippage limits. The owner approves large moves, can revoke delegation, and can withdraw. The design calls for Hedera scheduled approvals and a HIP-1215 heartbeat. |
| Operational state and audit | Use PostgreSQL for jobs, approvals, and execution state: it is the working copy that lets a worker restart without submitting twice. Use Hedera Consensus Service for decision and execution records, with HashScan links for verification: it is the public record. If the two disagree, the chain is right. |

The app and API, decision worker, executor worker, and PostgreSQL are planned as four Docker Compose services for local development. Use recorded market data and model responses for deterministic CI replay. Run a separate testnet check for signing, the scheduled heartbeat, and transaction reconciliation.

Keep the LP position under owner-recoverable custody. An executor-owned position would let the executor retain control after its vault permissions are revoked. Describe a change in liquidity units, range width, or inventory exposure using the actual unit measured. [Independent technical review](https://github.com/r0bops/MakerMind/blob/second-opinion/SECOND-OPINION.md)

SaucerSwap V3 order-book quoting, Uniswap on Robinhood Chain, and the x402 policy API are proposed integrations. Add network, deployment, and transaction references when an adapter runs end to end. [Product requirements](../HACKATHON-PRD.md)

## Added for the demo

The demo specification is in [DEMO.md](DEMO.md). It adds these parts to the stack:

| Part | Technology | Notes |
| --- | --- | --- |
| Event stream | One append-only list of agent events, served to the dashboard over server-sent events or a WebSocket and stored in PostgreSQL | Backtests and the live desk write the same events. The Hedera record is the same events. |
| Backtest engine | Node.js, using the Uniswap v3 SDK for position math | Runs the agents against recorded data with no chain. Includes a static baseline and a rule-based rebalancer. |
| Signals service | A small HTTP service with x402 payments (`@x402/hedera`) | Serves the volatility forecast, the LVR estimate and the imbalance signal |
| Bridge | LayerZero V2 omnichain tokens on Hedera testnet, Sepolia and Robinhood Chain testnet | Fallback: our own relayer from the scaffold-hbar `bridge` template |
| Uniswap venues | Trading API and Liquidity API where supported; contracts directly on Robinhood Chain testnet | Build-time help from the `uniswap-ai` skills |
| Helper bots | A price keeper and a flow bot, on accounts separate from the desk | Keep the test pools moving with the live reference price |

