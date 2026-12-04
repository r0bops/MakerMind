# Funded position report: USDG / TSLA on Robinhood Chain testnet

This is the first funded, read-only position report on the MakerMind desk. It covers the owner's Uniswap v4 NFT `1103185` in the USDG / TSLA pool on Robinhood Chain testnet. The normal desk page shows it under **Funded USDG/TSLA**, independent of the NVDA/ETH asset selector.

The report is a public read. It does not sign, fund, deploy or start a mainnet run.

## Verified public inputs

| Field | Value |
| --- | --- |
| Network | Robinhood Chain testnet, chain ID `46630` |
| Owner | `0x8EEd9B6Fbe43E34a683FB467ffBb7e6f82dbC4cB` |
| NFT | `1103185` in PositionManager `0x58daec3116aae6D93017bAAea7749052E8a04fA7` |
| PoolManager | `0x8366a39CC670B4001A1121B8F6A443A643e40951` |
| Pool ID | `0x38f88da1f16ec1ddafcb2be5b3a0ee82ea9944da87a009e9b5e6fbfb94ba384b` |
| Tokens | USDG `0x7E955252E15c84f5768B83c41a71F9eba181802F` (6 decimals), TSLA `0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E` (18 decimals) |
| Opening block | `161016101`, hash `0x1b2870520097f4b39f7cb0297bfbe03a3d8f169bcd1989a61c1815d2461605dc` |
| Mint transaction | `0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a` |
| Opening ticks | lower `226740`, upper `227940` |
| Opening liquidity | `6550625171` raw units |
| Actual opening deposit | `2339` USDG base units and `15999999998131` TSLA base units |
| Hedera audit record | topic `0.0.11720113`, sequence `11` |

[Mint receipt](https://explorer.testnet.chain.robinhood.com/tx/0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a) · [Position NFT](https://explorer.testnet.chain.robinhood.com/token/0x58daec3116aae6d93017baaea7749052e8a04fa7/instance/1103185) · [HCS audit message](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/11)

## API

`GET /api/desk/chain?asset=nvda` and `GET /api/desk/chain?asset=eth` both return the position in a new `robinhoodPosition` field. The existing `position` field remains the liquidity read for NFT `1102981`; callers that use it are unchanged.

The new object is a snapshot. Every observation pins:

- chain ID `46630`;
- block number, block hash and block timestamp;
- NFT owner and verification result;
- pool key, pool ID, tick bounds, liquidity, slot0 price and fee tier;
- the v4 position key and NFT salt used for fee accounting;
- token amounts in raw base units and decimal strings;
- uncollected fees from fee-growth state, or an explicit unavailable status;
- the opening deposit, hold benchmark, principal, fees and gross difference;
- attributable gas receipts in native wei/ETH;
- evidence links.

Raw integers are serialized as decimal strings. `amounts.withdrawable` rounds down; `amounts` rounds up to match mint semantics. Fees and USDG valuations round down.

### Sample result

Reproduced at block `161040537` (`0x1c6e5ac60f82007548a0cd845f48cbb9cadc5e7b4a7617b6cf64e8f2bc6c6baa`, `2026-12-04T20:09:37.000Z`):

```json
{
  "status": "live",
  "asOf": {
    "block": "161040537",
    "hash": "0x1c6e5ac60f82007548a0cd845f48cbb9cadc5e7b4a7617b6cf64e8f2bc6c6baa",
    "timestamp": "2026-12-04T20:09:37.000Z"
  },
  "pair": {
    "label": "USDG / TSLA",
    "quote": { "symbol": "USDG", "decimals": 6 },
    "base": { "symbol": "TSLA", "decimals": 18 },
    "price": { "usdgPerTsla": "134.384902258403568198" }
  },
  "position": {
    "tickLower": 226740,
    "tickUpper": 227940,
    "liquidity": "6550625171",
    "rangeStatus": "in",
    "positionKey": "0xb03304109994b82380827479478f4dad4b9369936c4a067b3e0c407199909f12",
    "salt": "1103185"
  },
  "amounts": {
    "usdg": { "raw": "2339", "decimals": 6, "formatted": "0.002339" },
    "tsla": { "raw": "15999999998131", "decimals": 18, "formatted": "0.000015999999998131" }
  },
  "fees": {
    "status": "zero",
    "usdg": { "raw": "0" },
    "tsla": { "raw": "0" }
  },
  "valuation": {
    "lpPrincipalRaw": "4489",
    "lpFeesRaw": "0",
    "lpTotalRaw": "4489",
    "holdRaw": "4489",
    "differenceRaw": "0",
    "differencePct": "0.000000"
  },
  "costs": {
    "status": "complete",
    "native": { "wei": "9897400000000", "eth": "0.000009897400000000" }
  },
  "net": { "status": "missing-conversion" }
}
```

`4489` USDG base units is `0.004489` USDG. The holding benchmark is the two amounts actually deposited, valued at the same block price. The report does not use the Permit2 approval caps (`10000` USDG and `32000000000000` TSLA).

## How the read is built

The adapter pins one block, then reads all state at that block:

1. `eth_chainId` must be `46630`.
2. `ownerOf(1103185)`, `getPositionLiquidity(1103185)` and `getPoolAndPositionInfo(1103185)` come from the PositionManager.
3. The pool key hash must equal the verified pool ID, the truncated PositionInfo pool ID must match, and the currencies, fee `3000`, tick spacing `60` and zero hook must match the deployment.
4. Pool state comes from `PoolManager.extsload` at the pool state slot. Slot0 supplies `sqrtPriceX96`, tick, protocol fee and LP fee; the liquidity word supplies active pool liquidity.
5. The position key is `keccak256(abi.encodePacked(PositionManager, tickLower, tickUpper, bytes32(tokenId)))`. Position state is read at the `positions` mapping slot. Its stored liquidity must equal `getPositionLiquidity`, which proves the NFT salt and key.
6. Global fee growth and the two tick fee-growth-outside values are read at the same block. Uncollected fees use the v4 `Position.update` formula: wrapped uint256 fee-growth delta × position liquidity / Q128.
7. Token amounts use the Uniswap tick range and the same slot0 price. The opening deposit is reproduced by rounding up; withdrawal values round down.
8. After the reads, the block is fetched again and its hash must match. A block change fails the observation rather than mixing two states.

### Rounding and quote direction

The pool orders USDG as token0 (6 decimals) and TSLA as token1 (18 decimals). The pool price is reported both ways:

- `usdgPerTsla = Q192 × 10^12 / sqrtPriceX96²`, scaled by `1e18`;
- `tslaPerUsdg = sqrtPriceX96² / (Q192 × 10^12)`, scaled by `1e18`.

TSLA is valued in USDG at the raw ratio `Q192 / sqrtPriceX96²`; no floating point enters the comparison. The opening basket is `2339 + 15999999998131 × Q192 / sqrt² = 4489` USDG base units at the mint price. The same block price values both the LP and the unchanged basket.

At the opening block, position math rounded up gives exactly `2339` / `15999999998131`; rounded down gives `2338` / `15999999998130`. The difference is one base unit in each token and is disclosed rather than hidden.

### Fees

At the observed blocks the position's stored fee-growth-inside values are zero. The lower tick's fee-growth-outside equals the current global fee growth, the upper tick's is zero, and the position's last fee growth is zero. The v4 formula therefore proves a genuine zero, not a missing read. Fees are serialized as `"0"` with `fees.status: "zero"`.

If the fee-growth read fails while the principal read succeeds, `fees.status` is `"unavailable"`, fee amounts are `null`, and `valuation.differenceRaw` is `null`. The API does not turn that into zero P&L.

### Costs

Gas is attributed from five public receipts: two token approvals, two Permit2 approvals and the mint. Their sum is `9897400000000` wei, or `0.000009897400000000` ETH. The UI shows this native amount and labels the comparison as gross of gas.

No time-aligned ETH→USDG conversion is configured for the testnet gas token. `net.status` is therefore `"missing-conversion"` and `net.netRaw` is `null`. The report does not invent an exchange rate. A caller can supply a documented conversion in the snapshot builder; when it is complete, gas is subtracted once and `net.status` becomes `"converted"`.

### Custody and desk-wide inventory

Only NFT `1103185` is in the benchmark. The owner wallet also holds USDG and TSLA, but a personal wallet balance does not prove desk custody. The API returns those balances as `custody.ownerWallet` with `includedInBenchmark: false`, and `custody.managedIdle.status` is `"not-established"`. A desk-wide total must add the opening counterpart of any idle inventory once custody is established.

The measured interval runs from opening block `161016101` to each snapshot block. The NFT owner, position liquidity, ticks and fee-growth-at-last-update match the opening facts at the sampled blocks, so no collection or liquidity update is reflected. A later collection, liquidity change or external flow would need its own accounting and sets `position.flowsReconciled` to `false`.

## Reproduce

From a clean checkout:

```sh
npm ci --prefix packages/decision
MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org \
  node packages/decision/reproduce-robinhood-position.mjs
```

The script:

- fetches the mint transaction, receipt, block and `Transfer` logs;
- checks the sender, destination, pinned block hash and NFT mint;
- sums the USDG and TSLA transfers from the owner to the PoolManager and requires `2339` / `15999999998131`;
- reads the position at the opening block using historical state, then checks round-up amounts against the receipt;
- reads a current snapshot and prints the block/hash, amounts, fees, costs and comparison.

`MAKERMIND_RHC_RPC_URL` can point at any Robinhood Chain testnet RPC with historical state. The public `https://rpc.testnet.chain.robinhood.com` endpoint serves current reads but does not serve historical state for the opening block; the receipt reconciliation still works there. `https://robinhood-testnet.drpc.org` reproduced the opening state in this run.

### Independent checks

- **Receipt reconciliation:** the mint receipt logs show exactly `2339` USDG and `15999999998131` TSLA transferred from the owner to the PoolManager, plus the NFT mint to the owner.
- **Opening state:** at block `161016101`, `getPositionLiquidity` is `6550625171`, the ticks are `226740`/`227940`, and round-up amounts equal the receipt deposit.
- **Fees:** global fee growth and both tick outsides produce fee-growth-inside zero; the position's stored last values are zero.
- **Gas:** each of the five receipts reports status `0x1`; `gasUsed × effectiveGasPrice` sums to `9897400000000` wei.

The Robinhood testnet Uniswap interface does not expose this position's amounts and fees at a historical block, so the venue-UI comparison could not be made. The contract reads above, the public receipt and the reproducible script are the independent check. The explorer's NFT page confirms the token and owner but does not calculate amounts or fees.

## Tests

Unit coverage is in `packages/decision/test/robinhood-position.test.mjs`:

- below-range, in-range, lower/upper-bound and above-range amounts;
- 6/18 decimal ordering and USDG/TSLA quote direction;
- round-up mint amounts versus approval caps;
- genuine zero fees;
- unavailable fee reads that do not become zero P&L;
- fees and gas counted once;
- position key and NFT salt;
- stale cache retaining the original timestamp and block;
- unavailable reads with no timestamp or valuation;
- successful empty positions;
- uint256 fee-growth wrapping;
- exact decimal formatting.

Browser coverage is in `packages/dashboard/test/desk-position.spec.mjs`:

- the funded report is visible with both NVDA and ETH selected and never appears as either holding;
- unavailable reads show no fabricated zero P&L or fresh block;
- cached reads show the original timestamp and block;
- the API result renders the raw amounts, zero fees, hold basket and evidence links.

CI does not call a live RPC. The Playwright tests mock the desk APIs with a checked-in snapshot; the reproduce script is the opt-in live check.

## Remaining work for issue #44

This slice closes the funded Robinhood position report only. Full issue closure still needs:

- **SaucerSwap:** a funded owner position on Hedera testnet (or mainnet), its NFT/serial or pool identity, opening deposit, fee accounting, block/consensus snapshot and receipt links. The existing Hedera range fixtures are replay evidence, not a funded position report.
- **Ethereum:** a funded Uniswap position (or a verified third-party read) on Ethereum mainnet with the same block-pinned principal, fee, hold and cost comparison.
- **Desk-wide total:** custody proof for managed idle inventory on each venue, plus each idle balance's opening counterpart. Wallet balances alone are not enough.
- **Costs:** time-aligned ETH→USDG, ETH→USDC and HBAR→USDG conversions, and any swap or x402 spend attributable to each measured run.
- **Venue UI checks:** a comparable-block UI observation for each venue. The Robinhood testnet UI limitation above should be replaced if an operator interface becomes available.
- **Collections and flows:** event-level accounting for fee collections, liquidity changes and external transfers after the opening block.

Issue #17 (shared exposure budget) and issue #34 (coordinated shift) are independent follow-ons. The owner and venue operators handle any later signing for #34.
