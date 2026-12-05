# Feedback for the Uniswap team

We built MakerMind, a multi-agent market making desk, at ETHGlobal Agentic Markets in December 2026. Uniswap is where most of our users already provide liquidity, so it was the first venue we integrated. This is what it was like to build on.

We used four things: the v4 contracts on Robinhood Chain testnet, the v3 contracts on Ethereum Sepolia, the Trading API, and the `uniswap-ai` skills.

## The short version

- Getting a price out of Uniswap was easy and reliable, both from the v4 quoter and from the Trading API.
- Proving that a v4 position was really ours, on a testnet with no official tooling, took most of our time.
- The Trading API stops at Robinhood Chain mainnet. Our position lives on testnet, so we could not use the API for the thing we most wanted it for.
- The tools are built for a developer writing an app. An agent that has to make decisions at run time needs something slightly different.

## What we liked

**The v4 quoter gives a price you can stand behind.** We ask it what a specific trade size would actually get, at a specific block, and store that next to every decision the desk makes. It was the cleanest part of the whole integration.

**The Trading API worked the first time we sent a valid request.** We asked for a TSLA/USDG quote on Robinhood Chain mainnet and got back the output, the route, the gas cost in dollars and the price impact. The same request worked on Sepolia by changing the chain and the token addresses.

**The `swap-integration` skill was the best documentation we found.** It explained how the response changes depending on the route, which we could not find on the public pages. We wrote our adapter against it.

## The hardest part: proving a v4 position on Robinhood Chain testnet

There is no API or SDK for Robinhood Chain testnet, so we called the v4 contracts directly, against a deployment someone else had made. Three things made that slow.

**We had to check the deployment ourselves.** Before trusting the PositionManager and PoolManager, we had to confirm that they pointed at each other and at the TSLA/USDG pool. An official list of testnet deployments would have saved us that work.

**We encoded the mint and settlement by hand.** The tick range and the token amounts had to be exactly right. TSLA has 18 decimals and USDG has 6, so the conversion mattered at every step, and a mistake there is silent.

**Reconciling the finished mint was the hardest check of all.** We wanted to prove exactly which tokens left the wallet, match that to the mint events, and confirm that the position NFT belonged to the owner. That needs the chain's state at the block of the mint. The public RPC only serves the current state, so we needed a separate provider just for that one read.

Once we had the proof, we published it to Hedera so that a reviewer can trace it back to the same transaction.

## What slowed us down

**The Trading API does not cover Robinhood Chain testnet.** Mainnet is supported and testnet is not. Anyone building on Robinhood Chain has to go live before they can test the API flow from start to finish. This was our biggest gap.

**The skill and the API disagree in two places.** The skill says we can ask for classic pool routes with `routingPreference: "CLASSIC"`. The API rejects that and accepts only `BEST_PRICE` and `FASTEST`. We limited the protocols to V2, V3 and V4 to get the same result. The skill also says chain IDs must be sent as text, but the API accepts numbers as well. Neither cost us long, but an agent following the skill to the letter would have been stuck on the first one.

**The answer comes in two different shapes.** A pool route puts the output amount in one place and a UniswapX order puts it somewhere else. One field that always holds the output would remove an easy mistake.

**The reference pages were hard to reach.** The getting-started page does not say how to get an API key. The detailed pages for the three main endpoints returned "not found" at the addresses meant for coding agents.

**A testnet quote can look valid and be meaningless.** Our Sepolia quote came back with 83% price impact, because the only pool for that pair is tiny. The response was correct, but nothing in it warns an agent that the price is not worth trusting.

**Smaller things.** We collected the Sepolia contract addresses by hand. There is no official subgraph for Robinhood Chain, so we read the pool over RPC and worked out the volume ourselves. We could not tell which chains the Liquidity API supports, so we manage positions through the contracts.

## What an agent needs that a developer does not

`uniswap-ai` is good at helping a coding agent write an integration. Our agents needed something at run time instead: get a quote, check an approval, build a swap, change a position, each as a tool they can call, each returning an unsigned transaction for the owner's vault to approve. We built that layer ourselves. We think many agent teams will build the same thing.

## What we would use tomorrow

1. Trading API and Liquidity API support for Robinhood Chain testnet.
2. A way to get a quote without a key, for read-only cross-checks like ours.
3. A run-time tool set for agents that returns unsigned transactions.
4. A warning in the quote when the liquidity behind it is thin.

## Where the code is

- The Uniswap AI skill we used: [`.agents/skills/swap-integration/SKILL.md`](.agents/skills/swap-integration/SKILL.md)
- Trading API adapter: [`packages/decision/uniswap-trading-api.mjs`](packages/decision/uniswap-trading-api.mjs), with tests in [`packages/decision/test/uniswap-trading-api.test.mjs`](packages/decision/test/uniswap-trading-api.test.mjs)
- v4 quote on Robinhood Chain testnet: [`packages/decision/robinhood-quote.mjs`](packages/decision/robinhood-quote.mjs)
- v4 and v3 positions: [`packages/decision/uniswap-v4-position.mjs`](packages/decision/uniswap-v4-position.mjs) and [`packages/decision/sepolia-position.mjs`](packages/decision/sepolia-position.mjs)
- The full list, with contract addresses and line numbers, is in the [README](README.md#how-we-use-uniswap).
