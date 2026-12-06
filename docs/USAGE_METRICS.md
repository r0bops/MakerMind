# Usage measurement

This is the reporting contract for issue #16. Report each window with its start and end timestamps, chain, and whether the evidence comes from replay, testnet, or production. Publish separate totals for each environment.

## Cohorts and definitions

- **Team operated account:** an account the team created, controls, funds, or operates for development, demos, or test fixtures. Count these separately and exclude them from independent-owner measures.
- **Independent owner:** a distinct owner who is not team operated and whose participation can be attributed from a consented interview/session or a verifiable deposit. Do not infer independence from an unfamiliar wallet address alone.
- **Returning owner:** an independent owner with qualifying activity on at least two distinct days in the same measurement window. Count the owner once, regardless of transaction count.
- **External deposit:** capital deposited by an independent owner into a MakerMind-controlled or explicitly managed position during the window. Record token, amount, chain, transaction, and whether it is a first or repeat deposit. Exclude team seed capital, test tokens, and internal transfers.
- **Transaction volume:** gross value moved by qualifying transactions. Report separately from unique owners and external deposits; repeated transfers by one account do not represent new users or new capital.
- **Projection:** a forecast or target. Label it as a projection and never include it in observed usage totals.

Use a pseudonymous owner key in public reports. Keep any mapping to a person's identity and consent record private. If team attribution or deposit provenance is unknown, place the event in an `unknown` bucket instead of treating it as external.

## Reporting table

Fill one row per measurement window. Use `N/A` when the evidence is not available; do not substitute zero.

| Window (UTC) | Environment / chain | Team operated accounts | Independent owners | Returning independent owners | External depositors | External deposits by token | Transaction volume | Unknown attribution | Source links / notes |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| _YYYY-MM-DD to YYYY-MM-DD_ | _replay / testnet / production_ | _N/A_ | _N/A_ | _N/A_ | _N/A_ | _N/A_ | _N/A_ | _N/A_ | _links_ |

### Measured test pool

| Window (UTC) | Environment / chain | Team operated accounts | Independent owners | Returning independent owners | External depositors | External deposits by token | Transaction volume | Unknown attribution | Source links / notes |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- | ---: | --- |
| Dec 4, 2026, 00:35:38.513883104 to 00:38:24.466874351 | Team replay / Hedera testnet, pool `0.0.11721059` | 1 | 0 | 0 | 0 | 0 | 15 swaps. Gross pool movement of 89.673860 `mmrUSDC` and 84.938151 `mmrUSD` | 0 | [Pool event log](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11721059/results/logs?timestamp=gte:1796344538.513883104&timestamp=lte:1796344704.466874351&limit=100&order=asc) |

The window includes the replayer's seed mint and each swap through the last receipt. The sole account deposited `100.000000 mmrUSDC` and `99.939308 mmrUSD` as team test capital. The gross movement sums absolute pool amounts per token and excludes the seed mint. Independent activity across the rest of MakerMind is unmeasured. [Verified replay](DECISION_REPLAY.md#recorded-market-clock)

For each external deposit, attach a supporting transaction or position reference and explain owner attribution. For a returning owner, retain evidence of activity on two distinct days. Deduplicate by pseudonymous owner key, not by transaction hash. If the window contains only team test traffic, report that plainly and leave independent usage as `N/A` or zero only when the cohort was actually measured.

### Measured desk transactions

From 3 December 2026 at 19:43 UTC through 6 December at 07:45 UTC (exclusive), four desk topics and six identified testnet transfers or contract transactions yielded 31 distinct consensus timestamps.

| Category | Transactions |
| --- | ---: |
| Vault audit messages | 15 |
| Analyst and Risk Officer coordination messages | 8 |
| Agent profile messages | 2 |
| SaucerSwap position #493 mint, approval, reduction and withdrawal | 4 |
| x402 signal purchases | 2 |

Four team accounts paid network fees in this sample. The x402 facilitator covered the fees for both signal purchases. The Analyst paid 0.05 HBAR in total for the signals. This count covers the named topics and receipts only. Independent participants, returning owners and external deposits are unmeasured across this window. The separate team replay above covers a different set of operations.

Run `node packages/decision/measure-testnet-usage.mjs` to reproduce the counts, consensus timestamps and payer IDs. [Public evidence and source URLs for all 31 transactions](evidence/hedera-usage-2026-12-06.json)

## Guardrails for comparisons

Compare windows only when their duration, environment, and attribution rules match. Keep testnet fixture activity separate from production adoption. Do not treat wallet creation, page views, agent proposals, reverted transactions, or team-funded positions as external deposits or returning users. If deposits are valued in a common currency, record the conversion source and timestamp; also retain the original token amounts.

An analytics pipeline and independently verified user data are pending.
