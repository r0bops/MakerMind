# Submission checklist and recording plan

Deadline: **Sunday 6 December 2026, 17:00 UTC**. Freeze code at **13:00 UTC** and keep the last four hours for deployment verification, recording, and the Hacker Dashboard.

## Current status

| Item | State | Evidence |
| --- | --- | --- |
| Mainnet pilot | Funded Hedera owner, settled wallet swaps and live pool reads. The 19-step desk simulation uses paper fills. | [Addresses, receipts and simulation](../README.md#mainnet-pilot-and-simulation) |
| Wallet-free evidence guide | Historical signals, testnet settlements and owner recovery, with five public records | [Judge guide](JUDGE_GUIDE.md) |
| TSLA/USDG live reference + executable quote | Implemented, live read | [LIVE_DECISION.md](LIVE_DECISION.md) · [RWA evidence](evidence/rwa-tsla-usdg-2026-12-05.json) |
| OpenCode Go models in the backend | Jev, Luna Decision, Gemini Decision, plus a separately prompted Gemini Risk Officer; fail-closed. 14 cases, 42 votes, 0 failures, 0 false-safe verdicts, 3 low-safety stressed-case actions exposed by the corrected gate | [Model benchmark](evidence/decision-model-benchmark.json) · [OpenAI comparison](evidence/decision-model-benchmark-openai.json) · [Risk Officer veto](evidence/risk-officer-veto-2026-12-05.json) · [Live decision](evidence/live-decision-2026-12-05.json) |
| Wallet-free judge view | `/demo` shows price, quote, session, models, risk, receipts | Playwright demo suite |
| Fresh Hedera decision record | **ESCALATE** on #530. Models split on a mapped price benchmark. The vault needs an eligible reference before a reduction can proceed. Also a separate Robinhood HOLD record. | [Hedera seq 14](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/14) · [seq 15](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/15) · [Robinhood seq 12](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/12) |
| Fresh Hedera settlement | Requires a fresh eligible reference, a positive risk-approved reduction, an active heartbeat and exact owner approval. Executor supports the deployed explicit-approval path. | [Fresh runbook](FRESH_SETTLEMENT.md) · [Ready snapshot](evidence/hedera-decision-snapshot-2026-12-05-late.json) |
| Stretch #57 paid signal | Two recorded testnet purchases have receipts. The current window offer is unpaid. A fresh purchase requires an owner-funded data allowance and a matching desk decision. | [X402_SIGNAL.md](X402_SIGNAL.md) |
| Historical clean-checkout test | The test at `f3b9705` verified the build and `/demo` without private configuration. The integration at `ca08250` passed the scaffold, dashboard and wallet CI suites. | [Integration checks](https://github.com/r0bops/MakerMind/pull/80/checks) |

The demo vault `0.0.11721194` is withdraw-only. The deployed revision exposes
`reductionNonce`, `approveReduction` and `executeReduction` but no standing
`mandate()` getter, so the live path is explicit owner approval. The owner key is
not in the repository. A fresh reduction first needs an eligible reference, actionable score and approved risk verdict. It then needs the owner to re-arm the heartbeat
and sign `approveReduction`; without that signature the recording shows the
ESCALATE record and the earlier #495 settlement separately.

### Hosted browser verification

On 6 December the hosted deployment reported `404ace99b7c28aec31c18098eb4246ae9231a314` before and after the browser checks. The merged template and desk also passed [release CI](https://github.com/r0bops/MakerMind/actions/runs/47628476935) and the [Scaffold HBAR smoke test](https://github.com/r0bops/MakerMind/actions/runs/47628476855). Clean Chromium contexts at 1366×900 and 390×844 reached the funded desk, verified the 0.5 mmrUSDC swap, opened the recorded #495 reduction link and displayed the #530 escalation. A browser-local receipt outage exposed the retry control. The recorded decision stayed visible.

Repeat the check against the final revision with `node packages/dashboard/scripts/verify-release.mjs "$RELEASE_URL" "$RELEASE_SHA"`. The script reads the deployed revision before and after both browser sessions and checks the reduction on Hedera’s testnet Mirror Node.

### Recording for the deployed revision

The captioned, silent walkthrough of released main revision `404ace99b7c28aec31c18098eb4246ae9231a314` runs 2:25.32. It shows the #495 settlement and HashScan receipt, the separate #530 escalation, the Robinhood testnet desk and a USDC depeg replay. The submission owner has the local H.264 file, `MakerMind-judge-404ace9.mp4`, at 1440×810. SHA-256: `1539bbe7e901c72a0a4092679d28f79ca6e4b3a0b8b2e774cc698f9c56322bd4`. Check the release revision before submission and refresh the recording if a different build is selected.

## Freeze check (13:00–14:00 UTC)

```sh
git status --short
npm ci --prefix packages/decision
npm ci --prefix packages/dashboard
npm test --prefix packages/decision
npm run test:desk --prefix packages/dashboard
npm run test:activity --prefix packages/dashboard
NEXT_TELEMETRY_DISABLED=1 npm run next:build
cd packages/dashboard && npx playwright test
```

If the build host cannot reach Google Fonts, set `NEXT_FONT_GOOGLE_MOCKED_RESPONSES` to the checked-in mock file used by CI. The clean-checkout build above succeeded with that override and with no `.env`.

Then verify the live endpoint from a clean server:

```sh
npm run start --prefix packages/dashboard -- --hostname 127.0.0.1 --port 3107
curl -s 'http://127.0.0.1:3107/api/desk/live-decision?size=0.001' | jq '{
  status, outcome: .decision.outcome, gate: .decision.gate.reason,
  votes: [.decision.models.votes[] | {id, choice, confidence}],
  riskOfficer: {status: .riskReview.status, reason: .riskReview.reason, model: .riskReview.model.model},
  hedera: [.hedera.positions[] | {serial, transaction, inRange}]
}'
```

The recorded Robinhood decision was `HOLD`. Compare the live decision with its own observation time, votes and gate. The separate Hedera position is #530. If a source is down, the screen must show `UNAVAILABLE` or `HOLD`, never a zero or a fabricated fill.

## Deployment check (14:00–15:00 UTC)

1. Deploy the same commit to the HTTPS host.
2. Set `OPENCODE_API_KEY` in the server environment only. Do not put it in a `NEXT_PUBLIC_*` variable.
3. Open `/desk?view=live-decision` without a wallet. Verify the reference, executable quote, observation times, current price gap, model votes and independent risk verdict. Refresh once and check the decision ID and timestamp.
4. Open `/demo` to verify the recorded #530 mint, #495 reduction receipt and links to the depeg and HIMS replays.
5. Check a 390 px mobile viewport and keyboard tab order.

## Recording (15:00–16:15 UTC)

Target 3:30, hard limit 4:00.

| Time | Screen | Say |
| --- | --- | --- |
| 0:00–0:20 | `/demo` title | "Fixed-range LPs react late, and small LPs cannot staff a desk." |
| 0:20–0:50 | Live decision cards | "This is the funded TSLA/USDG position. The reference is 405.33; the executable quote for 0.001 TSLA is 0.133682. The US market is closed, and the quote is 67% away from the benchmark." |
| 0:50–1:25 | Model table + risk check | "Jev selects HOLD from the Quant menu. Luna and Gemini answer independently. A separate Gemini Risk Officer reviews the exact proposal, and the deterministic gate cannot be overridden by a model." |
| 1:25–2:00 | Hedera decision #530 | "Kraken USDC/USD is a mapped benchmark for the test tokens. It supports a read-only comparison. It cannot authorize a reduction. Jev says HOLD; Luna and Gemini say ESCALATE. No reduction is signed." |
| 2:00–2:30 | HCS + receipts | "The executor published the Hedera proposal and risk verdict as HCS sequences 14 and 15. Below that are the real trader swap, exact owner approval, and #495 reduction from the recorded run." |
| 2:30–3:05 | Position #530 + funded desk | "The demo vault holds #530. The owner keeps custody; the executor is restricted. A fresh reduction requires an eligible reference, a positive score and risk approval before the owner can re-arm and sign." |
| 3:05–3:30 | Policy controls + model benchmark | "A fresh reference can pass; a closed market, stale feed, or 2% divergence fails closed. All three models passed the stale-price smoke test." |
| 3:30–3:45 | Replay links + close | "The depeg and HIMS cases are replay, labelled separately. The public record and the benchmark are in the repo." |

Record one clean take, then a backup take with the live endpoint pre-warmed (the decision cache is 30 seconds). Keep the browser zoom at 100% and hide bookmarks.

## Submit (16:15–17:00 UTC)

1. Upload the video.
2. Open the Hacker Dashboard.
3. Select **Hedera · Smartest DeFi Agent** and **Uniswap Foundation · Build with Uniswap**.
4. Paste the repository URL and the video URL.
5. Link the README, [LIVE_DECISION.md](LIVE_DECISION.md), the model benchmark, and the #530 escalation record and the #495 settlement receipt.
6. Confirm the submission before 17:00 UTC and save the confirmation.

### Project details · How it’s built

We tuned the questions we ask the agents and the rules that turn their answers into a decision. We compared 42 votes from Jev, GPT-6 Luna Decision and Gemini Decision across 14 cases, then tested Gemini separately as the Risk Officer. In one simulated case, Gemini voted to approve a reduction but rated it only 48.1% likely to execute safely. The desk escalated the proposal because that was below its 50% threshold. [Benchmark](evidence/decision-model-benchmark.json) · [Risk Officer replay](evidence/risk-officer-escalation-2026-12-06.json)

## If the owner signs before recording

1. Verify an eligible reference, a positive reduction score and an independent approval for the exact terms. Then the owner opens `/demo/funding`, arms the heartbeat and signs before expiry.
2. Restricted executor runs with `MAKERMIND_EXECUTOR_ID` and `MAKERMIND_EXECUTOR_KEY`.
3. Reconcile the receipt and capture the decision ID, owner approval, HCS sequence, and HashScan link.
4. Replace the HOLD paragraph in the script with the fresh decision and keep the #495 settlement labelled historical.
