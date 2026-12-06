# Technical design and local stack

The testnet worker uses the Hiero JavaScript SDK and MakerMind’s HCS-10 client. The Analyst proposes, Quant scores, the Risk Officer reviews, and the restricted executor submits exact owner-approved terms. The #493 reduction settled into the vault. [Decision and receipt](DECISION_REPLAY.md#settlement-into-the-vault)

The PRD proposes the Scaffold HBAR `payments-scheduler` template. The implementation uses Next.js and Foundry, and Docker Compose runs the dashboard and PostgreSQL. The decision and executor commands run separately.

| Layer | Technology | Runs where |
| --- | --- | --- |
| Contracts | Solidity, Foundry, and `MandateVault` | Hedera testnet |
| Dashboard and API | Next.js, HashPack, Mirror Node | Docker Compose service |
| Decision worker, executor worker | Node.js | Local commands |
| Operational state | PostgreSQL | Docker Compose service |
| Audit and identity | Hedera Consensus Service; HCS-14 identifiers with HCS-11 profiles | Hedera testnet |

| Component | Planned technology and responsibility |
| --- | --- |
| Dashboard and API | Show owner mandates, approvals, exposure, and performance versus holding. Use HashPack for wallet operations and Hedera Mirror Node data for the decision timeline. |
| Decision worker | Run the Analyst and Risk Officer with model APIs, the Hiero SDK and the custom HCS client. The original PRD proposed Hedera Agent Kit as a future plugin integration. A deterministic quant engine compares feasible actions with holding the same assets. The worker can propose, veto, or escalate a move. |
| Executor worker | Recheck the verdict and current mandate, then submit approved operations through the vault and reconcile the results. Give this worker the restricted execution key. |
| Vault and approvals | A Solidity `MandateVault` enforces pool, spending, exposure, and slippage limits. The owner approves large moves, can revoke delegation, and can withdraw. The design calls for Hedera scheduled approvals and a HIP-1215 heartbeat. |
| Operational state and audit | Use PostgreSQL for jobs, approvals, and execution state: it is the working copy that lets a worker restart without submitting twice. Use Hedera Consensus Service for decision and execution records, with HashScan links for verification: it is the public record. If the two disagree, the chain is right. |

The [mainnet operator rehearsal](MAINNET_OPERATOR.md) verifies live WETH/USDC venues and prepares unsigned owner transactions.

## Local test ground

Run `npm run compose:up` (or `docker compose up --build --wait`) from the repo root. Compose prepares the PostgreSQL tables before starting the dashboard and API at `http://127.0.0.1:3107`. The database listens on `127.0.0.1:55432` and keeps the ledger in a local Docker volume. Set `MAKERMIND_LOCAL_DASHBOARD_PORT` or `MAKERMIND_LOCAL_POSTGRES_PORT` if those host ports are in use.

For an owner onboarding session, set `MAKERMIND_DASHBOARD_VAULT_ID` to the participant's Hedera testnet vault for the same mock USDC/USD pair. Set `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` to the team's Reown project ID before building for HashPack. Use `MAKERMIND_RANGE_VAULT_ID` to choose the vault the Activity tab watches for range changes.

Use the recorded signal API by setting `MAKERMIND_MARKET_DATA_DIR` to the team's `data` folder and running `docker compose up --build --wait signals`. It listens on `127.0.0.1:4028` and reads the mounted files. The default stack starts the dashboard and database. Run the decision and executor commands separately when testing those workflows. Funded signing and settlement use the testnet runbooks.

Use `npm run compose:down` (or `docker compose down`) to stop the stack and keep the ledger. The private root package delegates the package installs, replay, Foundry tests, scoring check, and dashboard commands to the checked-in lockfiles; the GitHub workflow runs the replay, database, contract, and browser test suites separately from the funded testnet checks. [Root package](../package.json) · [Verification workflow](../.github/workflows/verify.yml) · [Scaffold HBAR release check](SCAFFOLD_HBAR_RELEASE.md)

Keep the LP position under owner-recoverable custody. An executor-owned position would let the executor retain control after its vault permissions are revoked. Describe a change in liquidity units, range width, or inventory exposure using the actual unit measured. [Independent technical review](https://github.com/r0bops/MakerMind/blob/second-opinion/SECOND-OPINION.md)

The route scorer evaluates SaucerSwap order-book economics. The Robinhood Chain testnet v4 mint, x402 testnet signal purchase and LayerZero testnet deliveries have public receipts. [Route scoring](ORDERBOOK_ECONOMICS.md) · [Uniswap mint](UNISWAP_VENUE_CHECK.md) · [Paid signal](X402_SIGNAL.md) · [Bridge runs](BRIDGE_TESTNET.md)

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
| RWA reference | Robinhood TSLA/USDG REST quotes, Kraken USDG/USD, and a multiplier-adjusted price policy | During the regular session the equity feed supplies the benchmark. After hours the desk compares the testnet swap with a same-size TSLA/USDG sell quote on Robinhood Chain mainnet, using its block timestamp. Halts, missing or stale data, and excessive price gaps block a swap. |
| Decision models | OpenCode Go System One: Jev 1.14, Luna Decision, Gemini Decision, with Qwen3 as the frozen local baseline | Jev selects from the deterministic Quant menu; independent votes and a separate risk review can veto or escalate |

