# Funded desk report: Robinhood + SaucerSwap

This report covers the live, funded testnet positions the MakerMind desk can read without signing. It adds the SaucerSwap V2 position and the desk-wide total to the Robinhood USDG/TSLA report.

The desk shows three separate views on `/desk`:

- **Funded USDG/TSLA** — Uniswap v4 NFT `1103185` on Robinhood Chain testnet.
- **Funded SaucerSwap** — SaucerSwap V2 NFT serial `493` in vault `0.0.11721019` on Hedera testnet.
- **Funded Sepolia** — Uniswap v3 NFT `235356` in the 0.05% WETH and pool test USDC market on Ethereum Sepolia.
- **Funded desk** — the combined live testnet total, with simulated balances excluded.

## SaucerSwap public inputs

| Field | Value |
| --- | --- |
| Network | Hedera testnet, chain ID `296` |
| Vault / owner | `0.0.11721019` / `0.0.11720073` |
| Position NFT | collection `0.0.1310436`, serial `493` |
| PositionManager | `0.0.1308184` · `0x000000000000000000000000000000000013f618` |
| Pool | `0.0.11720262` · `0x0000000000000000000000000000000000b2d646` |
| Tokens | USDC `0.0.429274` (6 decimals), tSTOCK `0.0.11720127` (6 decimals) |
| Fee / ticks | `3000` · lower `-600`, upper `600` |
| Opening mint | block `43899168`, tx `0x1808d37d1bbaeb276e732440a9f93bb1c87402aac749103714a2e5a296cad035`, deposit `5000000` USDC + `5000000` tSTOCK base units, liquidity `169187499` |
| 60% reduction | block `43899241`, tx `0xe0ffd9ca43a1d206e2ca481649f8081e6232a7f4aed9b018c0df595ef58eaed0`, collected `2999999` USDC + `2999999` tSTOCK, remaining liquidity `67675000` |
| Owner withdrawal | block `43899380`, tx `0xe1025a63fb6db73e6c3773b7f753b2c51fa155e61dbf00ff581b78e6a3d35801` |
| Hedera audit record | topic `0.0.11720113`, sequence `10` |

[Vault](https://hashscan.io/testnet/contract/0.0.11721019) · [Mint](https://hashscan.io/testnet/transaction/0x1808d37d1bbaeb276e732440a9f93bb1c87402aac749103714a2e5a296cad035) · [Reduction](https://hashscan.io/testnet/transaction/0xe0ffd9ca43a1d206e2ca481649f8081e6232a7f4aed9b018c0df595ef58eaed0) · [Withdrawal](https://hashscan.io/testnet/transaction/0xe1025a63fb6db73e6c3773b7f753b2c51fa155e61dbf00ff581b78e6a3d35801) · [HCS receipt](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/10) · [NFT](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.1310436/nfts/493)

## Demo vault position #530

The `/demo` walkthrough uses a second SaucerSwap position in the dedicated demo vault:

| Field | Value |
| --- | --- |
| Vault / owner | `0.0.11721194` / `0.0.11720073` |
| Restricted executor | `0.0.11719995` |
| Position NFT | collection `0.0.1310436`, serial `530` |
| Tokens | mmrUSDC `0.0.11721057`, mmrUSD `0.0.11721058` |
| Fee / ticks | `3000` · lower `-420`, upper `420` |
| Mint receipt | block `43962400`, tx `0xd8642b5b43a663a4c8ceb7b8968862478c519f7694ae991e67ffbb8c94fb3f92`, executor `0.0.11719995` |
| Current read | `4.525154` mmrUSDC + `4.872416` mmrUSD, liquidity `226231396`, in range |

The vault reports `withdrawOnly = true`. The deployed revision exposes the exact `reductionNonce`/`approveReduction`/`executeReduction` path but not a standing `mandate()` getter, so the owner must sign a fresh heartbeat and the exact action terms before a new reduction can execute. The recorded swap used a separate signer. The desk’s market-pressure control simulates a swap against current pool state using read-only calls. [Mint](https://hashscan.io/testnet/transaction/0xd8642b5b43a663a4c8ceb7b8968862478c519f7694ae991e67ffbb8c94fb3f92) · [NFT](https://testnet.mirrornode.hedera.com/api/v1/tokens/0.0.1310436/nfts/530) · [Vault](https://hashscan.io/testnet/contract/0.0.11721194)

## How the SaucerSwap read works

1. `eth_chainId` must be `296` (Hedera testnet).
2. The EVM block number, hash and timestamp are pinned. Mirror Node supplies the canonical Hedera block hash and consensus timestamp for the same block.
3. `positions(493)` comes from the SaucerSwap PositionManager. The token order, fee tier and ticks must match the verified pool.
4. The pool's `slot0`, `liquidity`, `ticks(lower)`, `ticks(upper)` and global fee growth are read at the same block.
5. Mirror Node confirms that vault `0.0.11721019` still owns NFT serial `493`, and returns the vault's idle USDC/tSTOCK.
6. After the reads, the EVM block hash is fetched again and must match. A block change fails the observation.

Current amounts are the withdrawable amounts, rounded down. The opening basket is the actual mint transfer `5.000000` USDC and `5.000000` tSTOCK. The 60% reduction left `67675000` liquidity units and collected `2.999999` of each token. Those proceeds were later withdrawn to the owner, so they are added to the total return once and are not also counted as current vault idle.

At the observed blocks the current LP amounts are `2.000000` USDC + `2.000000` tSTOCK. Fees are zero: global fee growth and both tick outsides are zero, and the position's tokens owed and last fee growth are zero. The valuation is therefore:

| Item | USDC base units | USDC |
| --- | ---: | ---: |
| Current LP principal | `4000000` | `4.000000` |
| Collected reduction proceeds | `5999998` | `5.999998` |
| Uncollected fees | `0` | `0.000000` |
| Total return | `9999998` | `9.999998` |
| Hold: actual mint basket | `10000000` | `10.000000` |
| Difference | `-2` | `-0.000002` |

The `-2` base units are the rounding difference between the actual mint deposit and the withdrawable remainder plus the settled collection. They are not hidden.

### Costs

Four public Hedera receipts are counted once:

| Receipt | Tinybar | HBAR |
| --- | ---: | ---: |
| Mint | `93545256` | `0.93545256` |
| Owner approval | `10650024` | `0.10650024` |
| Reduction and collection | `42511896` | `0.42511896` |
| Owner withdrawal | `12326496` | `0.12326496` |
| **Total** | **`159033672`** | **`1.59033672`** |

The Hedera Mirror Node exchange rate active at each consensus timestamp values these four receipts at 0.080483 USD in total.

## Robinhood position

The Robinhood read is unchanged and documented in the [USDG/TSLA report](DESK_POSITION_REPORT.md). At a comparable snapshot it reports:

| Item | USDG base units | USDG |
| --- | ---: | ---: |
| LP principal | `4489` | `0.004489` |
| Uncollected fees | `0` | `0.000000` |
| Hold: actual mint basket | `4489` | `0.004489` |
| Difference | `0` | `0.000000` |

Gas is `9897400000000` wei / `0.000009897400000000` ETH across five receipts. The last completed Coinbase ETH-USD minute candle before each transaction values these five receipts at 0.015338 USD in total.

## Ethereum Sepolia

The owner minted Uniswap v3 NFT `235356` on Ethereum Sepolia (chain ID `11155111`). The same transaction initialized the pool and deposited `0.100002` pool test USDC and `0.499999486950597461` WETH. The pool token labeled USDC is deployed at `0x768F42455A2D082E23ceeF7d51e5787C82d67a39`. Circle's Sepolia faucet uses a separate contract. [Mint receipt](https://sepolia.etherscan.io/tx/0xd8dbadfba33566fc0fe5170ec0c8421b30a1665070922c00cecd13b0c51db457) · [Pool](https://app.uniswap.org/explore/pools/ethereum_sepolia/0x12c9Dd87e0194EDD8D54547E0447E4bC38e87F9E) · [Circle testnet tokens](https://developers.circle.com/stablecoins/usdc-contract-addresses#testnet)

The desk verifies the receipt and pool, matches the current NFT owner and reads the liquidity and token amounts at one block. It displays the two token amounts and reports the mint's finality against the RPC's finalized block. `MAKERMIND_SEPOLIA_RPC_URL` can override the public Sepolia RPC.

## Desk total

The funded desk total only sums the live funded positions. It does **not** include the simulated desk-engine balances. Since the two funded venues quote in USDC and USDG, the combined total uses those stablecoins at par and keeps every native quote visible.

| Venue | Value | Hold | Difference | Native cost |
| --- | ---: | ---: | ---: | --- |
| Robinhood | `0.004489` USDG | `0.004489` USDG | `0.000000` USDG | `0.000009897400000000` ETH |
| SaucerSwap | `9.999998` USDC | `10.000000` USDC | `-0.000002` USDC | `1.59033672` HBAR |
| Ethereum Sepolia | See per-token amounts | — | — | — |
| **Desk** | **`10.004487` USD stable** | **`10.004489` USD stable** | **`-0.000002` USD stable** | native only |

The Sepolia position is reported in pool token units because the pool test USDC has no conversion into the combined stable-unit total.

The par conversion is explicit:

- USDC and USDG are both dollar stablecoins on the funded testnets.
- No cross-venue market or bridge conversion is available.
- Per-venue native quotes and costs remain visible.
- The desk shows the difference against holding before gas and after the nine matched receipts. Testnet gas uses USD reference prices. Swap and paid-data spend require their own attribution.

At 07:37 UTC on 6 December 2026 the combined difference was −0.000771 stable units before gas and −0.096592 after gas. Each conversion rounds to the nearest microdollar per receipt. The desk suppresses the combined after-gas result if either venue has incomplete receipts, an unexpected native fee, or an unavailable gross comparison. [Per-receipt evidence](../packages/decision/fixtures/funded-gas-prices.json)

To compare the saved prices and fees with the public transactions and rate providers, run `node packages/decision/reproduce-gas-prices.mjs --check`.

### Sample API result

`GET /api/desk/chain?asset=nvda` returns `robinhoodPosition`, `saucerswapPosition`, `sepoliaPosition` and `fundedDesk` alongside the legacy `position` field. The example below predates the Sepolia mint and historical gas conversion.

```json
{
  "position": { "id": "1102981", "liquidity": "978432938475734", "open": true },
  "saucerswapPosition": {
    "status": "live",
    "asOf": { "block": "43936104", "timestamp": "2026-12-04T21:35:04.000Z" },
    "owner": { "expected": "0.0.11721019", "observed": "0.0.11721019", "matches": true },
    "position": { "liquidity": "67675000", "rangeStatus": "in", "flowsReconciled": true },
    "amounts": {
      "quote": { "raw": "2000000", "decimals": 6 },
      "base": { "raw": "2000000", "decimals": 6 }
    },
    "fees": { "status": "zero", "quote": { "raw": "0" }, "base": { "raw": "0" } },
    "valuation": {
      "lpPrincipalRaw": "4000000",
      "collectedRaw": "5999998",
      "lpFeesRaw": "0",
      "totalReturnRaw": "9999998",
      "holdRaw": "10000000",
      "differenceRaw": "-2"
    },
    "costs": { "status": "complete", "native": { "tinybar": "159033672", "hbar": "1.59033672" } },
    "net": { "status": "missing-conversion" }
  },
  "fundedDesk": {
    "status": "live",
    "source": "live-testnet",
    "simulated": false,
    "total": {
      "valueRaw": "10004487",
      "holdRaw": "10004489",
      "differenceRaw": "-2",
      "feesRaw": "0",
      "net": { "status": "missing-conversion" }
    },
    "venues": [
      { "id": "robinhood", "status": "live", "valueRaw": "4489" },
      { "id": "saucerswap", "status": "live", "valueRaw": "9999998" },
      { "id": "ethereum", "status": "not-configured", "valueRaw": null }
    ]
  }
}
```

## Reproduce

From a clean checkout:

```sh
npm ci --prefix packages/decision
node packages/decision/reproduce-funded-desk.mjs
```

Set `MAKERMIND_RHC_RPC_URL` for the Robinhood read. The default Hedera RPC and Mirror Node are:

- `MAKERMIND_HEDERA_RPC_URL` default `https://testnet.hashio.io/api`
- `MAKERMIND_HEDERA_MIRROR_URL` default `https://testnet.mirrornode.hedera.com/api/v1`

The script reads both venues, prints the native and combined values, and does not sign anything.

## Tests

- `packages/decision/test/saucerswap-position.test.mjs` covers mint/reduction/withdrawal accounting, below/in/upper range amounts, 6/6 decimals, true zero fees, unavailable fee reads, owner/liquidity changes, stale cache, unavailable reads and one-time gas conversion.
- `packages/decision/test/funded-desk.test.mjs` covers the desk total, no double counting, partial reads, cached venue status and the no-position case.
- `packages/dashboard/test/desk-position.spec.mjs` covers the SaucerSwap tab, the desk total, identity separation and unavailable reads in the browser.
- CI uses checked-in fixtures and does not call a live RPC.

## Remaining for issue #44

- **Ethereum mainnet:** a funded MakerMind mainnet position remains a separate milestone in [#43](https://github.com/r0bops/MakerMind/issues/43).
- **Other costs:** associate any swap fees or paid-data charges with the positions before reporting an all-cost result.
- **Venue UI checks:** a comparable-block SaucerSwap/Robinhood UI observation if an operator interface becomes available. The independent contract reads and receipts remain the check.
- **More venue-specific flows:** new collections, liquidity changes or external transfers need their own accounting. The current observations reconcile the known reduction, collection and withdrawal.
- **Issue #17 and #34:** shared exposure budget and coordinated shift remain independent and require signing/funding evidence.

### NVDA pool discovery on Hedera mainnet

At block 103189166, SaucerSwap V2 factory `0.0.3946833` returned the zero address for NVDA/USDC and NVDA/WHBAR at each enabled tier queried (0.05%, 0.15%, 0.30%, and 1%). A Stocks quote or V1 pool cannot supply V2 position liquidity for these pairs. Provisioning capital and checking actual router flow remain open in [#45](https://github.com/r0bops/MakerMind/issues/45).

Reproduce the contract reads with `node packages/decision/check-nvda-pools.mjs 103189166`. Omit the height to check the latest block. The script also checks current Mirror Node token metadata and uses the current SaucerSwap pool catalog to discover fee tiers. [Pinned results](evidence/nvda-v2-pools-2026-12-06.json) · [Factory](https://hashscan.io/mainnet/contract/0.0.3946833)
