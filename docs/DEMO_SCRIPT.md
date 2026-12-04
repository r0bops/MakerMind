# MakerMind demo script

Open with the March 2023 USDC depeg. The PRD reports that forex-stablecoin LPs described static ranges reacting late, continuous monitoring they could not staff, and capital locked into one deployment. The depeg makes the first two issues visible with the same price path, owner approvals, and executable testnet route. The weekend equity case is available for questions and uses the separate tSTOCK replay. [Interview findings in PRD §1](https://github.com/r0bops/MakerMind/blob/main/HACKATHON-PRD.md#1-problem-statement) · [Demo scenario issue](https://github.com/r0bops/MakerMind/issues/23)

## 3 minute 35 second cut

| Time | Show and tell |
| --- | --- |
| 0:00–0:28 | **Problem and owner.** “We talked to 17 forex-stablecoin liquidity providers. They told us fixed ranges react late and continuous monitoring is hard to staff. MakerMind compares a liquidity decision against holding the same tokens and executes within the owner's terms.” Label the interviews as customer discovery. |
| 0:28–0:55 | **Historical market replay.** Start at the March 10 sample just after 20:00 UTC, with USDC at 0.99990000 USD. Show the separate Hedera testnet replayer, NFT serial 495, and its starting 28.000000 mock USDC and 27.812541 mock USD, with ticks −300 to 300. The test pool follows 20 recorded checkpoints within 5 basis points. |
| 0:55–1:47 | **Hedera testnet decision and receipts.** Show the 0.9920 warning and the separately signed owner approval and HCS-10 verdict. Open the receipt for the recorded 30% liquidity decrease. At 0.9850, show the approved exit of the remaining liquidity. Both settled inside the range before the next price sample. The vault received 40.158964 mock USDC and 15.774048 mock USD. |
| 1:47–2:18 | **Results at two checkpoints.** At the sampled range break, the staged exit was worth 53.610315 USD after the approvals and reductions, compared with 53.062651 USD for the zero-fee static LP estimate and 54.233341 USD for holding. Holding still led at the end, and the static LP finished slightly ahead of the exit after recovery. |
| 2:18–2:57 | **Separate spot hedge and paid signal.** At the March 13 reference of 0.991100, the asset weight remained 71.61% after withdrawing liquidity. At the same captured opening block only the V2 3,000 ppm route could quote the mock pair. The owner-signed swap returned the mix to 64.99%. In a later x402 test, paying 0.025 HBAR supplied the recorded reference for the same decision replay. The next purchase hit the budget before signing. |
| 2:57–3:35 | **Auditable controls and close.** Link the HCS-10 messages and show the separate vault's verified HIP-1215 callback followed by owner withdrawal. Close with the request for independent LPs to run a shadow report. Label the current usage measurements as team test activity. |

[Depeg observation and withdrawals](DECISION_REPLAY.md#live-desk-exits-during-the-depeg-replay) · [Spot hedge](DECISION_REPLAY.md#directional-hedge-on-hedera-testnet) · [x402 receipt](X402_SIGNAL.md) · [Heartbeat and owner withdrawal](https://github.com/r0bops/MakerMind/issues/8#issuecomment-7397087594)

## For the pitch and PRD

Use “MakerMind runs on Hedera testnet using recorded market inputs and team-seeded mock assets.” Use “template release planned” until a public Scaffold HBAR template passes a clean install and replay. The verified Uniswap pool is a third-party Robinhood Chain testnet position. MakerMind-controlled Uniswap settlement, V3 order placement, 1inch Aqua fork execution, and outside-LP onboarding are pending. The signed Aqua0 policy is a local mock interface. [Uniswap evidence](UNISWAP_VENUE_CHECK.md) · [Aqua0 mock](JIT_POLICY.md) · [Pitch and PRD alignment issue](https://github.com/r0bops/MakerMind/issues/20)

Keep the live testnet label on transactions and the replay label on price inputs and score comparisons. Use the exact owner-signed hedge and separate x402 run shown here. The spot swap receipt predates the paid signal experiment, so present the payment as a later reproduction of the decision. The organizer requires a two to four minute upload. [Submission rules](https://ethglobal.com/events/agenticmarkets/info/details)
