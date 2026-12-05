# Feedback for the Uniswap team

Notes from building MakerMind, a multi-agent market making desk, at ETHGlobal Agentic Markets (December 2026). We used the v4 contracts on Robinhood Chain testnet, the v3 contracts on Ethereum Sepolia, the Trading API, and the `uniswap-ai` skills.

## What worked well

- **The v4 quoter.** A size-specific `quoteExactInputSingle` call pinned to a block gave us an executable price we could record next to each decision. It was the cleanest part of the integration.
- **The Trading API on Robinhood Chain mainnet.** Once we had a key, a TSLA/USDG quote came back on the first valid request, with the route, gas cost in dollars and price impact. One request shape worked for Robinhood Chain and Sepolia by changing the chain ID and token addresses.
- **The `swap-integration` skill.** It was the clearest description of the Trading API we found. It documents the response shape for each routing type, which the public pages we read did not.

## The hardest part: proving a v4 position end to end on Robinhood Chain testnet

There is no Uniswap API or SDK path for Robinhood Chain testnet, so we called the v4 contracts directly against a third-party deployment. That meant:

- **Confirming the deployment ourselves.** We had to check that the PositionManager and PoolManager matched each other and the TSLA/USDG pool before trusting either. A published, verified list of testnet deployments would have saved this.
- **Encoding the mint and settlement by hand.** The tick range and token amounts had to be right, and TSLA has 18 decimals while USDG has 6, so the conversion mattered at every step.
- **Reconciling the finalised mint.** This was the most difficult check. We needed historical RPC reads to prove the exact token debits, match them to the mint events, and confirm that NFT `1103185` belonged to the owner. The public RPC serves current state only, so the opening-block read needs a historical-state provider.

We then published that evidence to Hedera Consensus Service so a reviewer can trace it back to the same transaction.

## What slowed us down

1. **No Trading API on Robinhood Chain testnet.** Mainnet (4663) is supported and testnet (46630) is not. Our funded position is on testnet, so we quote it on chain and can only use the API for the mainnet market. A team building on Robinhood Chain cannot test the API flow end to end before going live.
2. **The skill and the API disagree on `routingPreference`.** The skill lists `CLASSIC` as a valid value. The API rejected it: `"routingPreference" must be one of [BEST_PRICE, FASTEST]`. We restricted `protocols` to V2, V3 and V4 instead to keep the quote on pool routes.
3. **The skill and the API disagree on chain ID types.** The skill says `tokenInChainId` and `tokenOutChainId` must be strings. The API accepted both strings and numbers.
4. **The response shape depends on the routing type.** Classic routes return `quote.output.amount`; UniswapX orders return `quote.orderInfo.outputs[0].startAmount`. A single normalised output field would remove a class of bugs.
5. **The API reference was hard to reach.** The getting-started page does not say how to get a key, and the reference pages for `/quote`, `/check_approval` and `/swap` returned 404 at the machine-readable addresses we tried.
6. **Testnet liquidity makes quotes hard to sanity-check.** Our Sepolia WETH quote came back with 83% price impact, because the only pool for that pair is a thin test pool. A flag for "thin liquidity" in the response would help an agent decide whether to trust it.
7. **Sepolia contract addresses were hard to find.** We collected the v3 factory, position manager, router and quoter addresses by hand.
8. **No official subgraph for Robinhood Chain.** We read pool state over RPC and computed volume ourselves.
9. **Liquidity API coverage is unclear.** We could not tell which chains it supports, so we create and change positions through the contracts.
10. **No runtime tool for agents.** `uniswap-ai` helps a coding agent write an integration. Our agents needed something at run time: a quote, a route and a position change they can call as tools. We wrote that layer ourselves.

## What we would use next

- Trading API and Liquidity API support for Robinhood Chain testnet.
- A read-only `/quote` tier that needs no key, for cross-checks like ours.
- An agent-facing tool set (quote, check approval, build swap, change position) that returns unsigned transactions for a vault to approve.

## Where the code is

- Uniswap AI skill used: [`.agents/skills/swap-integration/SKILL.md`](.agents/skills/swap-integration/SKILL.md)
- Trading API adapter: [`packages/decision/uniswap-trading-api.mjs`](packages/decision/uniswap-trading-api.mjs), tests in [`packages/decision/test/uniswap-trading-api.test.mjs`](packages/decision/test/uniswap-trading-api.test.mjs)
- v4 quote on Robinhood Chain testnet: [`packages/decision/robinhood-quote.mjs`](packages/decision/robinhood-quote.mjs)
- v4 and v3 positions: [`packages/decision/uniswap-v4-position.mjs`](packages/decision/uniswap-v4-position.mjs), [`packages/decision/sepolia-position.mjs`](packages/decision/sepolia-position.mjs)
