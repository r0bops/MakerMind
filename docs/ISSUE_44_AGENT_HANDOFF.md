# Agent assignment for MakerMind issue #44

Implement the first funded, read-only position report on the MakerMind desk. A user opening `/desk` should be able to see what the owner’s Robinhood testnet USDG/TSLA position holds, what fees it earned, and how it performed against holding the starting tokens. Deliver a working API and UI, tests, and a reproducible comparison against chain data. You can complete this assignment with public reads. [Issue #44](https://github.com/r0bops/MakerMind/issues/44)

## Start from the dashboard on main

Fetch `origin/main` and create a new feature branch in a separate worktree. The HCS publishing branch contains uncommitted work. At handoff, remote main was `8a70c5e` and already included the desk chain route and asset registry. Read the root and dashboard `AGENTS.md`, `docs/TECH_STACK.md`, and the installed Next.js documentation for the routes you touch.

```sh
git fetch origin main
git worktree add -b feat/desk-position-results ../MakerMind-desk-results origin/main
cd ../MakerMind-desk-results
```

Inspect `packages/dashboard/app/api/desk/chain/route.js`, `packages/dashboard/app/desk/desk.jsx`, and `packages/dashboard/lib/assets.js` first. The chain route currently reads liquidity for **NFT 1102981** and caches the last good response. That NFT has its own identity. Preserve callers relying on the existing field and add the verified owner position explicitly. The asset selector currently offers NVDA and ETH. Give the USDG/TSLA testnet position its own clearly identified view or section so it cannot appear as NVDA or ETH holdings.

## Public inputs

| Field | Verified value at mint |
| --- | --- |
| Network | Robinhood Chain testnet, chain ID `46630` |
| Owner and NFT | `0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb`, token ID `1103185` |
| PositionManager | `0x58daec3116aae6d93017baaea7749052e8a04fa7` |
| Pool ID | `0x38f88da1f16ec1ddafcb2be5b3a0ee82ea9944da87a009e9b5e6fbfb94ba384b` |
| Opening block and ticks | `161016101`, lower `226740`, upper `227940` |
| Opening liquidity | `6550625171` raw units |
| Actual opening deposit | `2339` USDG base units (6 decimals) and `15999999998131` TSLA base units (18 decimals) |

Use the existing adapter in `packages/decision/uniswap-v4-position.mjs` for deployment details, verified token ordering and reconciliation. Inspect `pool-price.mjs` for existing quantity and price math. The HCS publication branch has a local evidence fixture, but a fresh checkout can reproduce the opening facts from the public receipts. Use a historical-state-capable Robinhood RPC for opening-block reads. The repo supports `MAKERMIND_RHC_RPC_URL`. [Finalized mint](https://explorer.testnet.chain.robinhood.com/tx/0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a) · [Hedera audit message](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/11)

## Implementation requirements

1. **Read a consistent snapshot.** Pin the network, block number, hash and timestamp for each observation. At that block check ownership, pool identity, liquidity, tick bounds, current pool price, token amounts and uncollected fees. Use the v4 pool’s actual position fee accounting, including its position key and NFT salt. Show a genuine zero when the read proves zero. Preserve precision through calculation and serialize raw integers as decimal strings.
2. **Value comparable inventories.** Start the position-level hold benchmark with the two amounts actually deposited. At each snapshot value both the LP and that unchanged basket using the same pool price and quote currency. Show principal, fees, hold value and difference. For a desk-wide total, explicitly identify the managed idle inventory and include its opening counterpart in the benchmark. A personal wallet balance on its own does not establish that inventory belongs to the desk.
3. **Account for costs once.** Identify gas from receipts, including attributable setup transactions, and any swap or x402 spend attributable to the measured run. Show costs in their native units. To report net performance, use a documented, time-aligned conversion to the reporting currency. Where cost coverage or a conversion is missing, display the available gross comparison and identify the missing input. Account for collections, liquidity changes and external flows when present, or bound the reported interval to the history you can reconcile.
4. **Make the result legible on the desk.** Show network, pair, NFT, as-of block, in-range status, amounts, fees and links to the evidence. Show useful precision for this very small deposit. Keep simulated, mainnet and testnet totals separate. Distinguish a successful empty-position read, an unavailable RPC, and cached data with its original timestamp. An unavailable read must not manufacture zero P&L or a fresh timestamp.
5. **Respect the scope.** Issue #44 also describes SaucerSwap and Ethereum. Ship this funded Robinhood slice through the normal desk entry point first. Identify remaining venue-specific reads and evidence for full issue closure. Public read-only verification is sufficient for this delivery. Signing, funding, deploying, and starting a mainnet run are outside this assignment.

## Acceptance and handback

- Open the normal desk page with both existing selector choices. Verify the USDG/TSLA position retains its asset and network identity. Verify existing desk quotes and simulation still work.
- Reproduce a snapshot from a clean checkout. Record block/hash, input amounts, fee amounts, quote direction, rounding, cost coverage and the resulting comparison. Check amounts and fees against the venue UI at a comparable block where available. If that testnet UI is unavailable, document the limitation and give an independent contract read or calculation so the result can still be checked.
- Cover below-range, in-range and upper-bound behavior, 6/18 decimal ordering, true zero fees, an unavailable fee read and a stale snapshot. Include a regression that catches using approval caps for the opening hold basket or counting fees/costs twice. Keep routine CI independent of live RPC availability.
- Run the relevant decision tests, dashboard desk tests, dashboard build and a browser check. Report exact commands, results, changed files, and any unverified criterion. Include a screenshot or sample API result with an as-of block and public receipt link.

## Independent follow-on work

The shared-budget and coordinated-shift work can proceed separately. Issue #17 needs evidence of reservation before signing, competing actions respecting the cap, and release after settlement. Issue #34 needs one coordinated public run with a SaucerSwap reduction, a budgeted Uniswap deployment, and a combined HCS message. The standalone mint above is evidence for the dashboard and issue #14. The owner and venue operators handle any later signing for #34. [Shared exposure budget](https://github.com/r0bops/MakerMind/issues/17) · [Coordinated shift](https://github.com/r0bops/MakerMind/issues/34)
