# SaucerSwap decision replay

Run the two scenarios from the repository root with `node packages/decision/replay.mjs`. Pass `weekend-shock` or `quiet-market` to run a single case. The JSON output includes the starting assets, projected fees and costs, remaining liquidity, collected assets, and value versus holding for each alternative. The unit tests run with `npm ci --prefix packages/decision && npm test --prefix packages/decision`.

The fixture uses the team-seeded USDC/tSTOCK position `0.0.1310436/488` at Hedera testnet block `43897784`. It holds `169187499` liquidity units between ticks `-600` and `600`. The model starts from the tokens represented by that position at the snapshot, about 5 USDC and 5 tSTOCK, with no additional inventory assigned to the mandate. The quote currency is USDC and the horizon is 24 hours. The external reference, forecast price, projected fees, and gas charge are synthetic assumptions for the replay. [Pinned snapshot](https://testnet.mirrornode.hedera.com/api/v1/blocks/43897784) · [Fixture details](TESTNET_FIXTURE.md) · [V2 amount math upstream](https://github.com/Uniswap/v3-core/blob/main/contracts/libraries/SqrtPriceMath.sol)

The 60% action removes `floor(liquidity × 6000 / 10000)` liquidity units from serial `488`. It removes `101512499` units and leaves `67675000`. The ticks stay fixed. At the initial mark, the replay expects collection of `2.999999 USDC` and `2.999999 tSTOCK`. The current vault leaves those tokens idle in owner-controlled custody. A smaller LP position changes the owner's exposure to future pool rebalancing and fees. A hedge would change net exposure only if the owner opened it and could maintain it through the horizon. The replay assumes no hedge transaction. [Liquidity reduction scope](https://github.com/r0bops/MakerMind/issues/2) · [Merged design decision](https://github.com/r0bops/MakerMind/blob/main/docs/DECISIONS.md)

| Scenario | Hold the starting tokens | Keep LP | Reduce 30% | Reduce 60% | Selected action |
| --- | ---: | ---: | ---: | ---: | --- |
| Weekend shock | 11.249997 USDC | 10.177264 USDC | 10.487082 USDC | 10.808902 USDC | Reduce 60% |
| Quiet market | 10.009997 USDC | 10.009829 USDC | 9.997879 USDC | 9.997929 USDC | Keep LP |

Holding means carrying the same starting token basket outside the LP as a valuation benchmark. The 60% reduction leads the available actions in the shock and trails the hold benchmark by `0.441095 USDC`. The quiet case favors leaving the existing position alone after costs. The scored 90% alternative is vetoed by the 60% mandate cap. A stale, divergent, malformed, or missing-reference mark blocks delegated reductions. Owner withdrawal remains a separate vault entry point. [Replay fixture](../packages/decision/fixtures/saucerswap-replay.json) · [Mark policy](PRICE_MARK_POLICY.md)

## Signed Hedera testnet execution

The owner first verified withdrawal from vault `0.0.11720797` with a separate NFT. The owner then transferred serial `488` into this vault and approved the exact replay-selected reduction with nonce `4`. The approval set a minimum of `2.984999` of each token. The executor submitted one reduction on Hedera testnet with the replayed market input and deterministic risk verdict. [Vault](https://testnet.mirrornode.hedera.com/api/v1/contracts/0.0.11720797) · [Owner approval](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0.0.11720073-1796342999-177836069) · [Execution receipt](https://hashscan.io/testnet/transaction/0x601512a70e4387b30477b08dc265d359f949ac2acb77d105d35848c6a8d6b713)

| Observed at settlement | Before | After | Change |
| --- | ---: | ---: | ---: |
| Liquidity units in serial `488` | 169187499 | 67675000 | −101512499 |
| Owner USDC balance | 14.700000 | 17.699999 | +2.999999 |
| Owner tSTOCK balance | 994.700000 | 997.699999 | +2.999999 |

Both ticks stayed fixed. The executor paid `0.42513912` testnet HBAR in actual transaction fees. The replay reports its modelled cost in USDC. This earlier deployment paid the owner directly. [Settlement fee record](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.11719995-1796343004-615912962) · [Recorded before and after balances](../packages/decision/fixtures/hedera-decision-run.json.result.json)

### Settlement into the vault

The updated deployment `0.0.11721019` settled the same action using a newly minted position, serial `493`, pinned at testnet block `43899168`. The two HCS-10 agents published a proposal and an approval for the exact reduction, and the owner separately approved the nonce and terms in the vault. The executor removed `101512499` of `169187499` liquidity units and reconciled the remaining `67675000` and the vault's receipt of `2.999999 USDC` and `2.999999 tSTOCK`. The vault held both tokens and the NFT at settlement. A repeated submit returned the original transaction ID. [Owner approval](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0.0.11720073-1796344581-008033303) · [Execution receipt](https://hashscan.io/testnet/transaction/0xe0ffd9ca43a1d206e2ca481649f8081e6232a7f4aed9b018c0df595ef58eaed0) · [Signed audit receipt](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/10)

Hedera ran the HIP-1215 heartbeat callback at `1796344880.082668302`. The vault entered withdraw-only mode, and the owner recovered both collected amounts in a single transaction. The vault's idle balances fell to zero, and the owner's balances rose by the recorded amounts. [Executed schedule](https://testnet.mirrornode.hedera.com/api/v1/schedules/0.0.11721084) · [Owner withdrawal](https://hashscan.io/testnet/transaction/0xe1025a63fb6db73e6c3773b7f753b2c51fa155e61dbf00ff581b78e6a3d35801)

```sh
node packages/decision/testnet-execution.mjs verify packages/decision/fixtures/hedera-inventory-run.json
```

### Recovery and public audit

The submit process wrote the transaction ID to an exclusive local journal before broadcasting, then exited without reading a receipt. A fresh reconcile process used that stored ID, checked the one reduction event, matched the owner balances and historical remaining liquidity, and published the execution receipt. Repeating submit returned the same ID with `sentNow: false`. Repeating reconcile reused the existing evidence. [Executor commands](../packages/decision/testnet-execution.mjs) · [Restart issue](https://github.com/r0bops/MakerMind/issues/13)

Topic `0.0.11720113` holds the proposal, risk verdict, owner approval, and execution receipt at sequences `3` through `6`. Its submit key is the executor's ECDSA key. The same testnet publisher signed each payload, which contains the network, vault, mandate version, nonce, expiry, and SHA-256 hash of the fixture and replay decision. The second message includes the veto of the 90% alternative. This run uses deterministic rules. Separate Analyst and Risk Officer identities over HCS-10 are tracked in issue #26. [Proposal](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/3) · [Verdict](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/4) · [Approval](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/5) · [Receipt](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/6)

Fetch the public records, verify their signatures, and check both approval and execution receipts from the repository root.

```sh
npm ci --prefix packages/decision
node packages/decision/testnet-execution.mjs verify packages/decision/fixtures/hedera-decision-run.json
```

### Executor identity

The executor's HCS-14 identifier wraps the same secp256k1 key that signs the HCS decision messages. Resolving the identifier yields testnet account `0.0.11719995`. Its HCS-11 memo points to the HCS-1 profile on topic `0.0.11720880`. The verifier checks the profile content hash, matches the account key to both topics' submit keys, verifies the signed decision records, and checks that the profile names that decision receipt. [Account and profile memo](https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.11719995) · [Published profile](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720880/messages/1) · [HCS-14 standard](https://hol.org/docs/standards/hcs-14/)

```sh
node packages/decision/testnet-identity.mjs verify 'uaid:did:zQ3shsP37V8UT9A6MzbufNYXZQJTk81mzEkJCDaJjFNXojQMq;uid=0.0.11719995;registry=makermind;nativeId=hedera:testnet:0.0.11719995'
```

### Separately keyed HCS-10 veto

In a separate testnet exercise, an Analyst account `0.0.11720934` proposed the 60% reduction and a Risk Officer account `0.0.11720937` vetoed it under a 30% test mandate. Each account used its own key. The HCS-10 connection topic `0.0.11720942` accepts one of the two keys for submissions. The executor checks the connection request and confirmation, the topic keys, the proposal, and the latest matching Risk Officer verdict before a new submission. The verdict binds the exact vault, nonce, reduction terms, and expiry. This exercise uses a deterministic rule for the Risk Officer. [Connection confirmation](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720939/messages/2) · [Proposal](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/1) · [Veto](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/2)

The executor rejects this plan with `HCS-10 veto: MANDATE_SIZE_LIMIT` before creating a transaction. This check uses public testnet evidence and needs no signing key. The updated vault run also verifies a separate proposal and approval on the same connection before the on-chain reduction receipt. [Positive proposal](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/3) · [Positive verdict](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/4)

```sh
node packages/decision/testnet-execution.mjs submit packages/decision/fixtures/hedera-coordination-veto.json
```

## Recorded market clock

The March 2023 depeg fixture contains 17 actual Kraken USDC/USD trades from March 10 through March 13 UTC. Each point records the first trade at or after a stated sampling time, including its trade ID and precise timestamp. The sampled low is `0.90590000 USD` per USDC. This is a sparse price path for the demo. [Recorded trades](../packages/decision/fixtures/usdc-depeg-kraken-2023-03.json) · [Kraken trade endpoint](https://docs.kraken.com/api-reference/market-data/get-recent-trades) · [Recorded-market issue](https://github.com/r0bops/MakerMind/issues/31)

`node packages/decision/market-clock.mjs 3600` prints the replay schedule at one second per historical hour. The clock preserves the order and relative spacing of the samples.

At 1200× speed, replayer `0.0.11721056` traded an isolated SaucerSwap V2 testnet pool `0.0.11721059` with two synthetic HTS assets, `mmrUSDC` and `mmrUSD`. The 17 checkpoints took 175 seconds and required 15 swaps. All were within the 5-basis-point tolerance, with a worst error of 3.03 basis points. The lowest sampled target, `0.90590000`, settled at `0.90589999`. At the final checkpoint the current price was already within tolerance, so the replayer skipped a swap. The replay account, assets and transactions are team test activity. [Isolated pool](https://hashscan.io/testnet/contract/0.0.11721059) · [Low checkpoint receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0.0.11721056-1796344578-380805669) · [All settlement checkpoints](../packages/decision/fixtures/hedera-usdc-market-replay-run.json)

The public verifier checks the pool, replayer, router, swap logs and price at every historical checkpoint. New testnet runs use a separate local journal prefix outside the repo.

```sh
node packages/decision/testnet-market-replay.mjs verify packages/decision/fixtures/hedera-usdc-market-replay-run.json
```

## Depeg warning simulation

`node packages/decision/depeg-replay.mjs` compares three uses of the same starting tokens. In the simulated `0.97–1.03` position, a warning at or below `0.995` removes 30% of the initial liquidity. A second warning at or below `0.985` removes the remainder if the sampled price is still in range. The fixture uses preset demo thresholds, charges `0.012 USD` per exit, and assumes zero fee income. The first warning appeared in the March 11 `02:00 UTC` sample at `0.9920`. The second appeared at `03:20 UTC` at `0.9850`, before the first below-range sample at `03:40 UTC`. [Additional sampled trades](../packages/decision/fixtures/usdc-depeg-warnings-2023-03.json) · [Simulation](../packages/decision/depeg-replay.mjs)

| Checkpoint | Holding | Static LP | Staged exit after costs |
| --- | ---: | ---: | ---: |
| March 11, 03:40 UTC | 49.222980 USD | 48.150687 USD | 48.655096 USD |
| March 13, 06:00 UTC | 50.411679 USD | 50.378616 USD | 50.366009 USD |

The staged exit reduced the mark-to-market loss against the static LP at the sampled range break. Holding led at both checkpoints, and the static LP finished ahead of the staged exit after the price recovered.

### Live desk exits during the depeg replay

The test desk used a separate owner and executor from the market replayer. It seeded mock pool NFT serial `495` with `28.000000 mmrUSDC` and `27.812541 mmrUSD` between ticks `-300` and `300`. At the first warning the owner-approved, risk-approved reduction settled at tick `-81` and removed `562349670` liquidity units. At the second warning, a separately approved reduction settled at tick `-152` and removed the remaining `1312149232` units. Both settled before the next recorded price checkpoint. The vault held `40.158964 mmrUSDC` and `15.774048 mmrUSD` after the two exits. [Seed mint](https://hashscan.io/testnet/transaction/0x8728eafa69956b02ac741a6ad89b3893259335aa229c82d60b8768240fdba2a6) · [First exit](https://hashscan.io/testnet/transaction/0x54097d1d21da2270a5f1d7121410001a47476affb68a77ce3eabdd63a276fcfb) · [Second exit](https://hashscan.io/testnet/transaction/0x3df218aa92dd8077544d173c718f09a8553a0db6723e2737524e642f6f2bd7e0)

| Historical reference checkpoint | Hold starting assets | Static LP without fee income | Settled exits after fees |
| --- | ---: | ---: | ---: |
| First below-range sample at `0.9436` | 54.233341 USD | 53.062651 USD | 53.610315 USD |
| End of path at `0.9911` | 55.563341 USD | 55.526884 USD | 55.517866 USD |

The live exit values use the collected token balances and deduct `1.14076200` testnet HBAR for the two reductions and their owner approvals. That is `0.057731 USD` at the recorded network rate. Test setup, HCS and market replayer fees are outside this action-cost comparison. The static LP estimate values the same starting liquidity and assumes zero fee income. Both reductions and all 20 price checkpoints were verified from public receipts. The price replayer resumed from its journal after a quote error. [Network rate at settlement](https://testnet.mirrornode.hedera.com/api/v1/network/exchangerate?timestamp=1796345435.946562104) · [Issue #32](https://github.com/r0bops/MakerMind/issues/32)

```sh
node packages/decision/testnet-depeg-proof.mjs packages/decision/fixtures/hedera-depeg-desk-run.json packages/decision/fixtures/hedera-depeg-market-run.json
```

## Directional hedge on Hedera testnet

The mock mandate targets a 60% allocation to `mmrUSDC`, with a 55–65% band. After the depeg exits, the vault still held 71.61% in the base asset at the recorded Kraken reference of 0.991100. The hedge engine looked for the smallest 0.001-token increment that would put the portfolio inside the band even at its minimum fill. It checked SaucerSwap V1 and the four V2 fee tiers at the same block. The V2 3,000 ppm pool was the only route for the two mock tokens. The quote included the pool fee and price impact.

The owner signed a withdrawal of exactly 3.737000 `mmrUSDC`, an allowance for that input, and the swap. The swap returned 3.671305 `mmrUSD` directly to the vault, above the 3.663963 minimum. The resulting vault balances were 36.421964 `mmrUSDC` and 19.445353 `mmrUSD`, for a 64.99% base share. The owner wallet ended at its starting token balances and the router allowance returned to zero. The three transactions cost 1.31781809 testnet HBAR. This run uses an owner-signed route with a recorded reference on replay tokens. Delegated execution and a live production oracle remain outside this proof. [Withdrawal](https://hashscan.io/testnet/transaction/0x7d90d78f62435a8cb86586676bbaf8010db0255567d7136162725f8e26867437) · [Swap](https://hashscan.io/testnet/transaction/0x765b174b34445a8d254a9e3557baa2de9f6d20cd76149075b57809ec425f91a3)

The simulation estimates loss avoided under a stated stress move instead of forecasting a return. A 25-basis-point stress case held because its estimated benefit was below the worst quoted cost. A headline without a valid reference held before requesting a quote. [Issue #33](https://github.com/r0bops/MakerMind/issues/33)

```sh
node packages/decision/testnet-hedge.mjs verify packages/decision/fixtures/hedera-spot-hedge-run.json
```
