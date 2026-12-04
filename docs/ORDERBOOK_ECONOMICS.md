# SaucerSwap V3 fill economics

## Public observations

At 01:20 UTC on December 4, 2026, the public mainnet API listed five open books. All reported zero quote volume over 24 hours, and none of the recent trade-tape entries fell within that window. The tape is market-wide. It does not identify whether a historical participant was an organic trader, a designated market maker, or a test account. MakerMind sent no mainnet orders or transactions. [Market list](https://orderbook-api.saucerswap.finance/books) · [Captured observation](../packages/decision/fixtures/saucerswap-v3-observation.json)

| Mainnet book | Taker fee shown by API | Maker rebate shown by API | Bid / ask levels | Latest fill on the tape (UTC) |
| --- | ---: | ---: | ---: | --- |
| HBAR/USDC | 12 bps | 0 | 3 / 22 | Nov 26, 19:58:56 |
| SAUCE/USDC | 12 bps | 0 | 0 / 3 | Nov 21, 03:45:34 |
| WETH/USDC | 12 bps | 0 | 0 / 0 | Nov 13, 11:24:45 |
| WBTC/USDC | 12 bps | 0 | 0 / 0 | Oct 8, 04:21:09 |
| USDT0/USDC | 6 bps | 0 | 0 / 0 | Sep 20, 20:48:59 |

The July calibration RFC reported zero external fills for its market maker across 25 days of two-sided quoting and a median settlement cost of 0.036 USD. The latest HBAR/USDC tape entry in this sample reconciles to a successful Hedera transaction with a network fee of 0.74533709 HBAR, about 0.04037 USD at consensus. This is the charge for that transaction. The current authenticated maker rebate and the per-fill cost on newer settlements are still unmeasured. The documentation describes a 25% cap on rebates relative to effective taker fees. Its proposed market schedule differs from the public configuration observed here. [Calibration RFC](https://gov.saucerswap.finance/t/saucerswap-v3-order-book-calibration-contract-migration-market-set-and-fee-configuration/385) · [Fee policy](https://docs.saucerswap.finance/protocol/saucerswap-v3/fees) · [Sample settlement](https://hashscan.io/mainnet/transaction/0x2cc480e0abce10528e2d656aacd7ea053c267f1224aced54fcd4237850911a5c)

## Quote comparison

The public book showed a 0.0451 USDC best bid for HBAR. Both sell sizes could fill at that bid. Even before applying the listed 12 bps taker fee, the book returned less than the direct V1 quote at block `0x6252b18`. Another AMM route would have to beat V1 to change the best AMM quote. SaucerSwap's documented router picks the book only when its fresh, full-size quote beats the best AMM all-in by at least 5 bps. These comparisons used public read-only calls. V2 Quoter returned a relay restriction and the documented Mirror REST call returned HTTP 429. [Routing policy](https://docs.saucerswap.finance/protocol/routing.md) · [Contract deployments](https://docs.saucerswap.finance/developers/contracts.md)

| HBAR to sell | V3 gross output (USDC) | V3 output after listed fee (estimated USDC) | Direct V1 output (USDC) |
| ---: | ---: | ---: | ---: |
| 350 | 15.785000 | 15.766058 | 17.702616 |
| 3,000 | 135.300000 | 135.137640 | 151.632812 |

A maker quote must offer takers a competitive executable price after fees. Its expected spread and rebate income must cover adverse selection and inventory costs after weighting by observed fill probability and comparing with the AMM or idle inventory. The $15 book minimum would gross $0.018 of taker fees at 12 bps before discounts and rebates, below the RFC's historical median settlement cost. Neither observed quote met the taker routing threshold, and the past-day sample supplied no data for calibrating MakerMind's expected fill probability.

Re-run the public capture with `node packages/decision/orderbook-economics.mjs`. The testnet discovery and signing-domain endpoints both returned HTTP 503 on repeated checks. The MakerMind testnet order remains pending. [Testnet API](https://docs.saucerswap.finance/api-reference/orderbook/overview) · [Order issue #27](https://github.com/r0bops/MakerMind/issues/27)
