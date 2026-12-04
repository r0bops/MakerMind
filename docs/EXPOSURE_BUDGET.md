# Shared owner exposure budget

The desk uses one PostgreSQL row per owner across all venues. A validated valuation expresses the maximum possible exposure of each position, open order, and exercisable quote in USD micro-units. The starting balance includes all three categories. The action coordinator binds a reservation to its valuation, venue, action ID, and exact terms hash.

1. Reserve the increase before signing. Each worker takes the same owner row lock, reads the current total, and writes the reservation in one transaction. A different venue uses the same remaining capacity.
2. Claim the reservation before signing. The first worker to claim it wins. Persist the signed transaction reference before broadcasting. Keep the full exposure reserved while submission or settlement is uncertain.
3. Replace the reservation with the confirmed exposure after venue reconciliation. Keep any exercisable remainder reserved until it fills, expires, or is canceled and the venue confirms the outcome. A worker can release an unsigned reservation immediately. Venue observations are ordered so delayed evidence cannot free capacity after a newer observation.
4. Refresh the valuation with current observations for every outstanding position, order, and quote. Resolve signed actions first. Previously reserved unsigned actions must be sized again against the new valuation.

The shared budget is an application control. Each venue still needs to enforce its approved transaction terms and provide authoritative balances, expiry and transaction reconciliation. The current PostgreSQL test uses fixtures for the SaucerSwap and Uniswap adapters. It does not establish live dual-venue enforcement. [Venue dependency](https://github.com/r0bops/MakerMind/issues/14) · [PostgreSQL row locks](https://www.postgresql.org/docs/16/explicit-locking.html#LOCKING-ROWS)

## Verify locally

Point the integration test at a disposable PostgreSQL database. The test initializes the schema and uses a distinct owner for each case.

```sh
npm ci --prefix packages/decision
MAKERMIND_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres npm run test:budget --prefix packages/decision
```

The concurrent case starts with 80 USD of exposure against a 100 USD cap. The SaucerSwap and Uniswap workers both request 15 USD while PostgreSQL holds the owner row. When the lock releases, exactly one worker reserves capacity and exactly one signing claim succeeds. The confirmed operation uses 10 USD, releasing the unused 5 USD. Confirmed expiry of the outstanding 25 USD quote raises available capacity to 35 USD. [Integration test](../packages/decision/test/exposure-budget.integration.mjs)
