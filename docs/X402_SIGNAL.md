# Paid market signal on Hedera testnet

The replay-backed merchant returned HTTP 402 for a recorded Kraken trade. The Analyst signed a 0.025 HBAR transfer, the x402 testnet facilitator sponsored the network charge, and the merchant returned HTTP 200 with the reference and the `PAYMENT-RESPONSE` header. Hedera Mirror Node records the exact debit to the Analyst and credit to the merchant. The facilitator paid 0.00399260 HBAR in network fees. [Hedera transaction](https://hashscan.io/testnet/transaction/0.0.9185802-1796346857-584932617) · [Mirror Node receipt](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.9185802-1796346857-584932617)

Before the purchase, the hedge replay held because it lacked an independent reference. The paid response supplied Kraken trade 6927979 at 0.991100 USD per USDC. The same testnet snapshot and policy then reproduced the 3.737000 mock-token hedge recommendation. The paid response contained replay data and this test generated no new swap. [Hedge evidence](DECISION_REPLAY.md#directional-hedge-on-hedera-testnet)

The allowance for paid data was 2,500,000 tinybars. The first purchase used it all and the next HTTP 402 offer was declined before signing. PostgreSQL reserves the price before the buyer signs, saves the signed transaction before it reaches the facilitator, and retains the reservation while settlement is uncertain. An integration test covers simultaneous purchases and rejects recording a receipt for a different transaction. [Test](../packages/decision/test/signal-budget.integration.mjs)

## Calculated depeg signal

In a separate sandbox run, the merchant used the recorded USDC depeg data to calculate and sell the 04:37 UTC checkpoint. The response includes volatility, modeled fees and loss versus rebalancing (LVR), market mood and Curve 3pool imbalance. The Analyst paid 0.025 test HBAR and the facilitator paid 0.00396350 HBAR in network fees. The next offer returned HTTP 402 and was declined with zero new signatures because the sandbox allowance was spent. [Hedera transaction](https://hashscan.io/testnet/transaction/0.0.9185802-1796354905-361806509) · [Saved run](../packages/decision/fixtures/hedera-x402-market-signal-run.json)

At the previous minute's checkpoint the same modeled position had a fee/LVR ratio of 1.054 and a 65% deployment cap. The paid checkpoint brought the ratio to 0.972. The replay switched from maintaining deployment to pulling back and set the recommended cap to zero. The settlement is public, the signal was delivered over loopback, and the replay submitted no position change. [Signal formulas and inputs](MARKET_SIGNALS.md)

## Verify

The verifier checks the public payments and recalculates the replay decisions. The calculated signal check also recreates the delivered response from the team's recorded data. The pre-signing rejection was observed in each local run and can also be exercised by the integration test. [Pinned market data](https://github.com/r0bops/MakerMind/tree/b9a61021608b9f8e1c3a1687f61c6de29edfe8c5/data)

```sh
npm ci --prefix packages/decision
node packages/decision/testnet-signal-purchase.mjs verify packages/decision/fixtures/hedera-x402-signal-run.json
node packages/decision/testnet-signal-purchase.mjs verify packages/decision/fixtures/hedera-x402-market-signal-run.json /path/to/data
```

A new sandbox run uses `testnet-signal-purchase.mjs run <new-evidence.json>` with the configured testnet Analyst key in `MAKERMIND_X402_BUYER_KEY` and a local PostgreSQL connection in `MAKERMIND_X402_DATABASE_URL`. Add the pinned `data/` folder as the final argument to buy the calculated checkpoint. Add `--decision-id=desk:…` to bind the payment receipt, remaining budget and replay effect to the live decision that consumed the signal. The sandbox merchant listens on loopback port 4027. Keep the database journal available while recovering a payment. [Hedera x402 exact scheme](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_hedera.md)

## Following a payment into a desk decision

Pass `--decision-id=` followed by the prepared `desk:` identifier when running the signal purchase. The buyer records that ID with the resource and price before signing. A retry must name the original decision. The wallet-free Activity view checks the exact buyer debit and merchant credit on the Mirror Node, then groups the payment under the decision recorded in the buyer’s ledger. Older purchases remain visible under their transaction IDs.

The receipt proves the transfer. The local ledger supplies the decision association. A separate, signed Analyst proposal and Risk Officer verdict are required to prove how either agent used the signal. The recorded purchases above predate that linkage.

## Current USDC/USD observation for the funded desk

The live merchant can compare the executable 0.5 mmrUSDC quote at a pinned Hedera testnet block with up to 50 recent Kraken USDC/USD trades. The product retains the trades from the preceding 120 seconds, their exchange timestamps and IDs, the snapshot digest, the risk limit and the expiry. Its advisory reports the largest divergence in that sample. A mapped benchmark alone cannot authorize the vault to trade.

At 08:15:04 UTC on 6 December 2026, 37 trades produced a worst gap of 250 bps for the quote at block 43996920. The market limit was 300 bps. The observation expired at 08:16:41 UTC. This was a read-only offer preview. [Recorded inputs](evidence/hedera-window-offer-2026-12-06.json)

Recalculate that preview offline:

```sh
node packages/decision/testnet-signal-purchase.mjs inspect-live docs/evidence/hedera-window-offer-2026-12-06.json
```

For a new purchase, use the prepared desk decision containing its bound snapshot. The buyer requires the same decision ID and its existing testnet spending allowance. A plain snapshot report also works for an unpaid preview.

```sh
node packages/decision/testnet-signal-purchase.mjs prepare-live offer.json prepared-decision.json
node packages/decision/testnet-signal-purchase.mjs run payment.json --live-offer=offer.json --decision-id="$(jq -r .decision.id prepared-decision.json)"
node packages/decision/testnet-signal-purchase.mjs verify payment.json --live-offer=offer.json
```

The buyer checks expiry before signing. The merchant checks it again before settlement. Live purchases require an existing buyer allowance in PostgreSQL. The follow-up challenge checks the remaining allowance without reserving or spending it. An exhausted allowance records a denial. Use the same offer and ledger to recover an earlier payment. The receipt establishes amount and consensus time. The local offer reproduces the advisory, and Activity displays its sample size, gap and status at payment. A new paid result and a signed handoff showing that the roles consumed it are still outstanding.

### Hand a settled window to the Risk Officer

Use the same operator plan to prepare the desk decision and capture its window. After the existing x402 buyer command returns a payment, pass its native Hedera transaction ID and the original offer when preparing the Analyst proposal. Run these commands while the snapshot and the purchased observations are current.

```sh
node packages/decision/prepare-desk-decision.mjs operator-plan.json --paid-window=offer.json --payment="$PAYMENT_ID" --out=paid-proposal.json
node packages/decision/publish-desk-hcs.mjs analyst paid-proposal.json
node packages/decision/review-desk-proposal.mjs paid-proposal.json --proposal-sequence="$ANALYST_SEQUENCE" --out=paid-verdict.json
node packages/decision/publish-desk-hcs.mjs risk paid-verdict.json
```

Each role checks the buyer reservation and merchant delivery in PostgreSQL, the exact transfer on Hedera, the decision ID, snapshot digest and observation window. The Analyst message names the payment transaction. Both signed messages commit to the paid observation in their action digest. The Risk Officer receives the measured gap and the benchmark classification. A mapped reference permits a veto or escalation. The desk Activity tab groups the payment and both HCS records by decision ID. The commands above require a fresh paid receipt and two role signatures. The recorded 6 December window is an unpaid observation.
