# Feedback for the Uniswap team

We built MakerMind, a multi-agent market making desk, at ETHGlobal Agentic Markets in December 2026. Uniswap is where most of our users already provide liquidity, so it was the first venue we integrated. This is what it was like to build on.

## What we used

| Piece                         | What it does in MakerMind                                                                                                               | Code                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Trading API**               | A live, executable TSLA/USDG quote on Robinhood Chain mainnet, shown beside every decision on `/demo`. The same adapter quotes Sepolia. | Request: [`uniswap-trading-api.mjs` L32-L45](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-trading-api.mjs#L32-L45) · call: [L75-L91](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-trading-api.mjs#L75-L91) · response: [L53-L73](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-trading-api.mjs#L53-L73) · in the decision endpoint: [`route.js` L17-L23](https://github.com/r0bops/MakerMind/blob/main/packages/dashboard/app/api/desk/demo/decision/route.js#L17-L23) |
| **v4 SDK**                    | Builds the mint of our v4 position on the execution path, with `V4PositionPlanner`.                                                     | [`uniswap-sdk.mjs` L38-L48](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-sdk.mjs#L38-L48) · used in [`uniswap-v4-position.mjs` L70-L87](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L70-L87)                                                                                                                                                                                                                                                                                    |
| **v3 SDK**                    | The reference for our tick and amount maths. A check compares the two across the tick range.                                            | [`uniswap-sdk.mjs` L21-L34](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-sdk.mjs#L21-L34) · [`uniswap-sdk-check.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-sdk-check.mjs) · [`uniswap-sdk.test.mjs`](https://github.com/r0bops/MakerMind/blob/main/packages/decision/test/uniswap-sdk.test.mjs)                                                                                                                                                                                          |
| **v4 Quoter**                 | A size-specific executable price for the testnet position, pinned to a block and stored with each decision.                             | [`robinhood-quote.mjs` L26-L47](https://github.com/r0bops/MakerMind/blob/main/packages/decision/robinhood-quote.mjs#L26-L47)                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **v4 PositionManager**        | Our funded TSLA/USDG position on Robinhood Chain testnet: check the pool, mint, reconcile, value.                                       | Contracts: [`uniswap-v4-position.mjs` L4-L12](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L4-L12) · pool check: [L55](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L55) · reconcile: [L130](https://github.com/r0bops/MakerMind/blob/main/packages/decision/uniswap-v4-position.mjs#L130) · value: [`robinhood-position.mjs` L407](https://github.com/r0bops/MakerMind/blob/main/packages/decision/robinhood-position.mjs#L407)                                 |
| **v3 PositionManager**        | Our funded WETH position on Ethereum Sepolia.                                                                                           | [`sepolia-position.mjs` L47](https://github.com/r0bops/MakerMind/blob/main/packages/decision/sepolia-position.mjs#L47)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Uniswap AI (`uniswap-ai`)** | The `swap-integration` skill is in the repo for our coding agents. The Trading API adapter was written against it.                      | [`.agents/skills/swap-integration/SKILL.md`](https://github.com/r0bops/MakerMind/blob/main/.agents/skills/swap-integration/SKILL.md)                                                                                                                                                                                                                                                                                                                                                                                                                   |

Contract addresses, our position NFTs and the mint transactions are in the [README](https://github.com/r0bops/MakerMind/blob/main/README.md#how-we-use-uniswap). Two commands reproduce the integration: `npm run uniswap:quote` (Trading API, needs a key) and `npm run uniswap:sdk-check` (SDK against our real mint).

## The short version

- **The Trading API was the fastest part.** A valid request returned a usable quote straight away.
- **The v4 SDK does exactly what the contracts expect.** Its planner reproduces the calldata of our real mint byte for byte.
- **Our AI coding agents ignored the SDK.** We asked for the API and the SDK from the start and used the skills, and the agents still wrote the first version as raw contract calls. It took several more rounds to move the execution path over.
- **Robinhood Chain testnet is where the tooling runs out.** The Trading API covers mainnet only, so the position we actually fund cannot use it.
- **Agents need tools at run time**, and today's tools are made for writing code.

## What worked well

**The Trading API.** We asked for a TSLA/USDG quote on Robinhood Chain mainnet and got the output amount, the route, the gas cost in dollars and the price impact. The same request worked on Sepolia by changing the chain and the token addresses. We show the quote next to each decision as a check on the price the desk is about to act on.

**The v4 SDK's position planner.** `V4PositionPlanner` and `V4PositionManager.encodeModifyLiquidities` produced the same bytes as the transaction that minted our position. That gave us a simple, strong test: build the mint with the SDK and compare it with the calldata on chain.

**The v3 SDK as a reference.** We compare our own tick and amount maths with `TickMath` and `SqrtPriceMath` at more than 8,000 ticks and at prices below, inside and above a range. They agree everywhere. Having an official implementation to test against is worth a lot.

**The v4 Quoter.** A size-specific quote pinned to a block is a price we can stand behind, and we store one with every decision.

**The `swap-integration` skill.** It was the clearest description of the Trading API we found. It explains how the response changes with the route, which we could not find on the public pages.

## What slowed us down

### Trading API

**It does not cover Robinhood Chain testnet.** Mainnet is supported and testnet is not. Our funded position is on testnet, so the API can only quote the mainnet market beside it. Anyone building on Robinhood Chain has to go live before they can test the API flow from start to finish. This was our biggest gap.

**The answer comes in two shapes.** A pool route puts the output amount in `quote.output.amount`. A UniswapX order puts it in `quote.orderInfo.outputs[0].startAmount`. One field that always holds the output would remove an easy mistake.

**A quote can look valid and be meaningless.** Our Sepolia quote came back with 83% price impact, because the only pool for that pair is tiny. The response was correct, but nothing in it tells an agent the price is not worth trusting.

**A key is needed even to read a price.** For a read-only check like ours, a keyless quote tier would make the API much easier to try.

### SDK

**The v4 SDK does not load as an ES module in Node.** Its ESM build uses directory imports, which Node rejects. We load the CommonJS build through `createRequire`.

**It depends on ethers v5.** Our project is on ethers v6, so both are installed, and we keep the SDK out of anything the browser loads.

**The planner needs a full `Pool` object to encode a mint.** Only the pool key is used, but we still have to supply a price, liquidity and tick. A way to build a mint from the pool key alone would be simpler for a new position on a pool we have not read yet.

### Contracts on Robinhood Chain testnet

This is where most of our time went. With no API there, we worked against the v4 contracts directly, on a deployment someone else had made.

**We had to check the deployment ourselves.** Before trusting the PositionManager and PoolManager, we confirmed that they pointed at each other and at the TSLA/USDG pool. An official list of testnet deployments would have saved that work.

**Decimals are easy to get wrong.** TSLA has 18 decimals and USDG has 6, so the conversion mattered at every step, and a mistake there is silent.

**Reconciling the finished mint was the hardest check.** We wanted to prove exactly which tokens left the wallet, match that to the mint events, and confirm that the position NFT belonged to the owner. That needs the chain's state at the block of the mint. The public RPC serves current state only, so we needed a separate provider for that one read.

Once we had the proof, we published it to Hedera so that a reviewer can trace it back to the same transaction.

### Docs and skills

**The skill and the API disagree in two places.** The skill lists `routingPreference: "CLASSIC"`. The API rejects it and accepts only `BEST_PRICE` and `FASTEST`; we limited `protocols` to V2, V3 and V4 to get pool routes. The skill also says chain IDs must be sent as text, but the API accepts numbers too. An agent following the skill to the letter would be stuck on the first one.

**The reference pages were hard to reach.** The getting-started page does not say how to get an API key, and the detailed pages for the three main endpoints returned "not found" at the addresses meant for coding agents.

**Smaller things.** We collected the Sepolia contract addresses by hand. There is no official subgraph for Robinhood Chain, so we read the pool over RPC. We could not tell which chains the Liquidity API supports, so we manage positions through the SDK and the contracts.

## AI coding agents reach for raw contract calls, not the SDK

Most of our code was written with AI coding agents. We told them at the start to use the Uniswap API and SDK, and we used the skills. They still wrote the v4 integration as hand-encoded contract calls: ABI strings, action bytes and tick maths typed out from memory. We only noticed after the first version was deployed. For the next few iterations we had to spell out, change by change, that the execution path should use the Trading API and the SDK.

We think this will be common. An agent knows the contract ABI from its training data and can produce working calldata in one step, so it does not go looking for a library even when it has been asked to. The result runs, but it repeats maths the SDK already has and hides mistakes the SDK's types would catch.

What would help:

- **Say "use the SDK first" in the skills and in `llms.txt`.** The `swap-integration` skill covers the Trading API well. We found nothing that steers an agent to `V4PositionPlanner` for positions.
- **Give a short, copyable SDK example for each common action:** mint, increase, decrease, collect. An agent will copy ten lines before it writes eighty lines of encoding.
- **Make the v4 SDK load in plain Node.** An agent that hits an import error on its first try will fall back to raw calls.

## What an agent needs that a developer does not

`uniswap-ai` helps a coding agent write an integration. Our agents needed something at run time: get a quote, check an approval, build a swap, change a position, each as a tool they can call, each returning an unsigned transaction for the owner's vault to approve. We built that layer ourselves on top of the Trading API and the SDK. We think many agent teams will build the same thing.

## What we would use tomorrow

1. Trading API and Liquidity API support for Robinhood Chain testnet.
2. A v4 SDK that loads as an ES module and does not need ethers v5.
3. Skills and `llms.txt` that send agents to the SDK first, with copyable examples.
4. A run-time tool set for agents that returns unsigned transactions.
5. A keyless, read-only quote, and a warning when the liquidity behind a quote is thin.
6. An official list of testnet deployments.
