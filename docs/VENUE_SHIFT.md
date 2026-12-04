# Cross-venue liquidity shift

The shift planner requires higher observed volume on the destination and an expected gain above modeled costs. It values the two maximum Uniswap deposits using their upper-bound USD marks and checks both caps against idle destination inventory. Each venue uses its own assets. The source record ties the SaucerSwap reduction to the owner, NFT, consensus block and HCS audit. [Planner](../packages/decision/venue-shift.mjs) · [Hedera receipt verifier](../packages/decision/testnet-execution.mjs)

With the owner row locked, the coordinator records the verified source reduction and reserves the allowed destination exposure. The source position keeps the same ticks, so its bound decreases in proportion to the remaining liquidity, rounded up. The destination signing claim binds the exact mint and source receipt. The coordinator records the signed destination transaction hash before broadcast and keeps the full reservation through settlement. The finalized public destination evidence supplies the transaction and position fields for a combined HCS record. [Budget](EXPOSURE_BUDGET.md) · [Uniswap adapter](UNISWAP_VENUE_CHECK.md)

## Verified rehearsal

The run verified the existing public SaucerSwap reduction of serial `493` from `169187499` to `67675000` liquidity units. It then signed and settled a new mint on a local fork of Robinhood Chain testnet using the wallet's own mock inventory. With a modeled cap of 14 USD, the source replacement took total tracked exposure from 14 USD to 8.074001 USD, including the 0.074 USD cap reserved for Uniswap. The fork mint's exact receipt, NFT ownership and spend were reconciled. There is no combined public HCS record for the fork run. [Hedera reduction](https://hashscan.io/testnet/transaction/0xe0ffd9ca43a1d206e2ca481649f8081e6232a7f4aed9b018c0df595ef58eaed0) · [Source HCS receipt](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/10)

The range preview independently declines a proposed recenter when 0.05 quote units of modeled additional fees fall below 0.60 in modeled costs. Sepolia remains a simulated venue for this scenario. A public dual-venue run still needs a funded Uniswap position and execution on the destination testnet. [Range preview](RANGE_MANAGEMENT.md)

Start a fresh Robinhood fork and point the test at a disposable PostgreSQL database. The source receipt inspection uses public Hedera testnet data.

```sh
anvil --fork-url https://rpc.testnet.chain.robinhood.com --chain-id 46630 --host 127.0.0.1 --port 8556
MAKERMIND_VENUE_SHIFT_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres \
  node --test packages/decision/test/uniswap-v4-fork.integration.mjs
```
