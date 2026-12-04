# Shadow report pilot

Open **Shadow report** from the dashboard, or visit `/shadow-report` on the local dashboard. The report applies an LP's maximum permitted liquidity reduction to a SaucerSwap V2 testnet snapshot. The LP can choose the action they would normally take and compare its modeled ending value with MakerMind's and the value of holding the same assets. The price, LP fee and transaction-cost assumptions come from the selected replay scenario. The position uses team-issued tSTOCK. [Decision model and assumptions](DECISION_REPLAY.md) · [Snapshot block](https://hashscan.io/testnet/block/43897784)

The page accepts the participant's mandate limit and hypothetical strategy. It evaluates them in the browser and provides a copyable summary. The operator can use a consenting external LP's real limit while leaving their wallet, position and identifying details private.

## Run the session

1. Confirm the participant is an independent LP and agrees to share the constraint they want to test. Separately ask which feedback, if any, may be quoted publicly.
2. Enter the agreed limit and the action the LP would take before showing the recommendation. Show the three modeled ending values and explain the scenario assumptions. Save what was shown in the private session record.
3. Ask what the participant would do after seeing the report, which input they would challenge, and what detail is missing. Record one change to make from that feedback. Link the change and any participant-approved feedback on the issue.

## Validation status

The team PRD records 17 discovery interviews and zero completed external shadow reports. The local sample exercises the same workflow, but the external trial count remains zero until a consenting participant reviews a result and provides feedback. [Discovery figures](https://github.com/r0bops/MakerMind/blob/design/HACKATHON-PRD.md) · [Pilot issue](https://github.com/r0bops/MakerMind/issues/9)
