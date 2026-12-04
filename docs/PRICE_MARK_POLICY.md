# Price marks for the Hedera test pair

This policy defines deterministic mark validation for the seeded USDC/tSTOCK fixture. It is a test policy, not a production oracle integration. The pool starts at 1 USDC per tSTOCK, but that seeded spot price is not evidence of fair market value. Until a live, independent reference source is integrated and checked, the agent must not use this fixture price to authorize or size new risk.

## Mark contract

Represent a mark as `USDC per tSTOCK`, with both token amounts normalized using their onchain decimals (6 for USDC and 6 for tSTOCK). Each mark must include the source identifier, observed value, observation timestamp, and the Hedera testnet block or Mirror Node consensus timestamp used to obtain it. Do not infer a fresh timestamp from the time the worker reads a cached response.

For deterministic local fixtures only:

- **Source:** the seeded SaucerSwap V2 USDC/tSTOCK pool (`0.0.11720262`), queried at the captured fixture block. The initial ratio is 1 USDC per tSTOCK.
- **Reference:** an explicitly supplied reference value in USDC per tSTOCK. The fixture's initial ratio may be used to exercise validation only; it is not an independent market reference.
- **Maximum mark age:** 60 seconds at the decision timestamp.
- **Maximum divergence:** 100 basis points from the supplied reference, calculated as `abs(mark - reference) / reference * 10_000`.

The 60-second and 100-basis-point limits are test-vector settings, not an approved production mandate. A production source and thresholds require owner approval before use.

## Deterministic validation vectors

Use decision time `2026-12-03T20:00:00Z`, source `saucerswap-v2:0.0.11720262`, and reference `1.000000 USDC/tSTOCK` for these local cases:

| Case | Mark | Observed at | Expected result |
| --- | ---: | --- | --- |
| Valid | `1.005000` | `2026-12-03T19:59:30Z` | Accept for fixture validation: age 30s, divergence 50 bps |
| Stale | `1.000000` | `2026-12-03T19:58:59Z` | Reject: age 61s |
| Divergent | `1.020000` | `2026-12-03T19:59:30Z` | Reject: divergence 200 bps |
| Missing reference | `1.000000` | `2026-12-03T19:59:30Z` | Reject: no independent reference |

On rejection, do not size, approve or submit a new risk action, and record the rejection reason with the decision. Keep owner exits available: invalid pricing must not prevent the owner from withdrawing a position or assets. The vault's custody and withdrawal controls are described in [the testnet fixture](TESTNET_FIXTURE.md).

## Limitation

The deterministic replay now runs the validator and blocks delegated actions when a mark fails. The owner withdrawal test covers exit independently of the worker's mark. A live independent reference adapter and an owner-approved production price policy are still needed. [Validator](../packages/decision/price-mark.mjs) · [Replay tests](../packages/decision/test/replay.test.mjs) · [Replay notes](DECISION_REPLAY.md)
