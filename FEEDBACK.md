# Feedback for the Uniswap team

We built MakerMind, a multi-agent market making desk, at ETHGlobal Agentic Markets in December 2026. Uniswap is where most of our users already provide liquidity, so it was the first venue we integrated. This is what it was like to build on.

We used five things: the v4 contracts on Robinhood Chain testnet, the v3 contracts on Ethereum Sepolia, the Trading API, the v3 and v4 SDKs, and the `uniswap-ai` skills.

## The short version

- Getting a price out of Uniswap was easy and reliable, both from the v4 quoter and from the Trading API.
- Proving that a v4 position was really ours, on a testnet with no official tooling, took most of our time.
- The Trading API stops at Robinhood Chain mainnet. Our position lives on testnet, so we could not use the API for the thing we most wanted it for.
- The tools are built for a developer writing an app. An agent that has to make decisions at run time needs something slightly different.
- Our AI coding agents wrote raw contract calls and never reached for the SDK. We think that will be common, and the skills could steer agents to the SDK first.

## What we liked

**The v4 quoter gives a price you can stand behind.** We ask it what a specific trade size would actually get, at a specific block, and store that next to every decision the desk makes. It was the cleanest part of the whole integration.

**The Trading API worked the first time we sent a valid request.** We asked for a TSLA/USDG quote on Robinhood Chain mainnet and got back the output, the route, the gas cost in dollars and the price impact. The same request worked on Sepolia by changing the chain and the token addresses.

**The `swap-integration` skill was the best documentation we found.** It explained how the response changes depending on the route, which we could not find on the public pages. We wrote our adapter against it.

## The hardest part: proving a v4 position on Robinhood Chain testnet

Uniswap's APIs do not cover Robinhood Chain testnet, so there was no hosted route to mint or quote there. We called the v4 contracts directly with ethers, against a deployment someone else had made. We should have started from the v4 SDK. We moved the mint to the SDK's position planner afterwards, and it reproduces the calldata of our real mint byte for byte, so it would have saved us the hand encoding. It would not have helped with the two slowest parts, which were checking the deployment and reconciling the result. Three things made the work slow.

**We had to check the deployment ourselves.** Before trusting the PositionManager and PoolManager, we had to confirm that they pointed at each other and at the TSLA/USDG pool. An official list of testnet deployments would have saved us that work.

**We encoded the mint and settlement by hand.** The tick range and the token amounts had to be exactly right. TSLA has 18 decimals and USDG has 6, so the conversion mattered at every step, and a mistake there is silent.

**Reconciling the finished mint was the hardest check of all.** We wanted to prove exactly which tokens left the wallet, match that to the mint events, and confirm that the position NFT belonged to the owner. That needs the chain's state at the block of the mint. The public RPC only serves the current state, so we needed a separate provider just for that one read.

Once we had the proof, we published it to Hedera so that a reviewer can trace it back to the same transaction.

## What slowed us down

**The Trading API does not cover Robinhood Chain testnet.** Mainnet is supported and testnet is not. Anyone building on Robinhood Chain has to go live before they can test the API flow from start to finish. This was our biggest gap.

**The skill and the API disagree in two places.** The skill says we can ask for classic pool routes with `routingPreference: "CLASSIC"`. The API rejects that and accepts only `BEST_PRICE` and `FASTEST`. We limited the protocols to V2, V3 and V4 to get the same result. The skill also says chain IDs must be sent as text, but the API accepts numbers as well. Neither cost us long, but an agent following the skill to the letter would have been stuck on the first one.

**The v4 SDK does not load as an ES module in Node.** Its ESM build uses directory imports, which Node rejects, so we load the CommonJS build through `createRequire`. It also depends on ethers v5 while our project is on v6, so both end up installed.

**The answer comes in two different shapes.** A pool route puts the output amount in one place and a UniswapX order puts it somewhere else. One field that always holds the output would remove an easy mistake.

**The reference pages were hard to reach.** The getting-started page does not say how to get an API key. The detailed pages for the three main endpoints returned "not found" at the addresses meant for coding agents.

**A testnet quote can look valid and be meaningless.** Our Sepolia quote came back with 83% price impact, because the only pool for that pair is tiny. The response was correct, but nothing in it warns an agent that the price is not worth trusting.

**Smaller things.** We collected the Sepolia contract addresses by hand. There is no official subgraph for Robinhood Chain, so we read the pool over RPC and worked out the volume ourselves. We could not tell which chains the Liquidity API supports, so we manage positions through the contracts.

## AI coding agents reach for raw contract calls, not the SDK

Most of our code was written with AI coding agents. Left to themselves, they wrote the v4 integration as hand-encoded contract calls: ABI strings, action bytes and tick maths typed out from memory. Nobody chose to skip the SDK. It was simply never suggested, and the code worked, so we did not notice until we wrote this feedback.

We think this will be common. An agent knows the contract ABI from its training data and can produce working calldata in one step, so it never goes looking for a library. The result runs, but it duplicates maths the SDK already has and hides mistakes that the SDK's types would catch.

What would help:

- **Say "use the SDK" first in the skills and in `llms.txt`.** The `swap-integration` skill covers the Trading API well. We found nothing that steers an agent to `V4PositionPlanner` for positions.
- **Give agents a short, copyable SDK example for each common action**: mint, increase, decrease, collect. An agent will copy a ten-line example before it writes eighty lines of encoding.
- **Make the v4 SDK load in plain Node.** An agent that hits an import error on the first try will fall back to raw calls.

## What an agent needs that a developer does not

`uniswap-ai` is good at helping a coding agent write an integration. Our agents needed something at run time instead: get a quote, check an approval, build a swap, change a position, each as a tool they can call, each returning an unsigned transaction for the owner's vault to approve. We built that layer ourselves. We think many agent teams will build the same thing.

## What we would use tomorrow

1. Trading API and Liquidity API support for Robinhood Chain testnet.
2. A way to get a quote without a key, for read-only cross-checks like ours.
3. A run-time tool set for agents that returns unsigned transactions.
4. A warning in the quote when the liquidity behind it is thin.

## How we used each piece, and where the code is

| Piece                    | How MakerMind uses it                                                                                                                                        | Code                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Trading API**          | A live executable TSLA/USDG quote on Robinhood Chain mainnet, shown beside every decision on `/demo`. The same adapter quotes Sepolia.                       | Request: [`uniswap-trading-api.mjs` L32-L45](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-trading-api.mjs#L32-L45) · call: [L75-L91](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-trading-api.mjs#L75-L91) · response: [L53-L73](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-trading-api.mjs#L53-L73) · in the decision endpoint: [`route.js` L15-L35](https://github.com/r0bops/MakerMind/blob/main/packages/dashboard/app/api/desk/demo/decision/route.js#L15-L35) · tests: [`uniswap-trading-api.test.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/test/uniswap-trading-api.test.mjs) |
| **Uniswap AI**           | The `swap-integration` skill from `uniswap-ai` is in the repo for our coding agents. The Trading API adapter was written against it.                         | [`.agents/skills/swap-integration/SKILL.md`](https://github.com/r0bops/MakerMind/blob/main/.agents/skills/swap-integration/SKILL.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Uniswap SDKs**         | `@uniswap/v4-sdk` builds the v4 mint on the execution path, and matches the real transaction's calldata. `@uniswap/v3-sdk` checks our tick and amount maths. | Mint on the execution path: [`uniswap-v4-position.mjs` L70-L87](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L70-L87) · SDK module: [`uniswap-sdk.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-sdk.mjs) · check: [`uniswap-sdk-check.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-sdk-check.mjs) · tests: [`uniswap-sdk.test.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/test/uniswap-sdk.test.mjs)                                                                                                                                                          |
| **v4 quoter**            | A size-specific executable price for the testnet position, pinned to a block and stored with each decision.                                                  | [`robinhood-quote.mjs` L26-L47](https://github.com/r0bops/MakerMind/blob/main/packages/decision/robinhood-quote.mjs#L26-L47)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **v4 PositionManager**   | Check the pool, mint the TSLA/USDG position, and reconcile the mint against the chain.                                                                       | Contracts: [`uniswap-v4-position.mjs` L4-L12](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L4-L12) · pool check: [L55](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L55) · mint: [L70](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L70) · reconcile: [L130](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L130)                                                                                                                                                                                                         |
| **v4 position state**    | Live value and fees of the position for the desk.                                                                                                            | [`robinhood-position.mjs` L407](https://github.com/r0bops/MakerMind/blob/main/packages/decision/robinhood-position.mjs#L407)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **v3 PositionManager**   | Read and value the WETH position on Ethereum Sepolia.                                                                                                        | [`sepolia-position.mjs` L47](https://github.com/r0bops/MakerMind/blob/main/packages/decision/sepolia-position.mjs#L47)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Range and tick maths** | The same v3 and v4 maths prices positions on every venue, including SaucerSwap.                                                                              | [`uniswap-math.mjs` L39-L70](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-math.mjs#L39-L70)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Contract addresses, our position NFTs and the mint transactions are listed in the [README](https://github.com/r0bops/MakerMind/blob/main/README.md#how-we-use-uniswap).
