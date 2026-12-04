# SaucerSwap range management

The range planner converts twice the hourly volatility estimate into a tick half-width, rounds out to the pool's spacing, and keeps the spot inside the proposed range. It widens and narrows around the existing center. When the width stays suitable and spot has moved at least halfway toward an edge, it considers recentering. Expected additional fees must exceed modeled costs. When minting is closed, the planner declines a proposal that would put base-buying liquidity above the recorded anchor. The mock pair has the base asset as token0. [Planner](../packages/decision/range-policy.mjs) · [Recorded signals](MARKET_SIGNALS.md)

Each range replacement requires exact owner approval for the old serial, removed liquidity, collection minima, replacement range, token caps, slippage minima, HBAR fee cap and deadlines. The executor uses that approval once. SaucerSwap ticks belong to a position NFT, so the vault closes the old range and mints a new serial within one transaction. The vault funds the replacement solely from the collected assets, keeps any leftovers and clears both manager allowances. A failed mint rolls back the reduction. The owner can revoke the executor and recover the replacement and idle inventory. [Contract](../packages/foundry/contracts/MandateVault.sol)

The rehearsal uses historical Kraken volatility, the isolated Hedera testnet pool, and explicit fee and market-closure inputs chosen for the test. It tests execution and decision gates. Testing expected fees on a live production market requires depth and fee data for the actual position.

## Verified seed and range preview

The vault holds testnet seed serial `497` with `160015310` liquidity units between ticks `-420` and `420`. The public seed receipt and historical block reproduce the preview below. The three proposed replacements are awaiting live execution. [Vault](https://hashscan.io/testnet/contract/0.0.11722277) · [Seed mint](https://hashscan.io/testnet/transaction/0x44808d0cd0c00953eae0f0fee53cb8a1f78a751696ee3aa22741950651a16e59)

| Decision | Forecast | Proposed ticks |
| --- | --- | --- |
| Widen | 4.955% hourly volatility | −1020 to 1020 |
| Narrow | 0.04567% hourly volatility | −300 to 300 |
| Decline recentering | 0.05 quote units in modeled additional fees against 0.60 in modeled costs | −480 to 120 |
| Decline closed-mint proposal | The proposed range would place buy liquidity above the anchor | −480 to 120 |
| Recenter | 0.75 quote units in modeled additional fees against 0.60 in modeled costs | −480 to 120 |

Pass the recorded `data/` folder used by the [historical backtest](HISTORICAL_BACKTEST.md) to run the preview.

```sh
node packages/decision/testnet-range-proof.mjs preview 0.0.10434865@1796352288.666411712 /path/to/data
npm test --prefix packages/decision
forge test --root packages/foundry
```
