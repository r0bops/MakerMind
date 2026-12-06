# Uniswap venue check: Robinhood Chain

**Checked:** December 4, 2026
**Decision:** Robinhood Chain testnet has a live Uniswap V4 TSLA/USDG pool. The MakerMind owner's funded NFT `1103185` settled in block `161016101` and is now read by the desk's funded position report.

## What the published deployments establish

Robinhood Chain documentation lists mainnet chain ID `4663` and testnet chain ID `46630`. It provides separate RPC and explorer endpoints for the testnet. [Robinhood Chain network configuration](https://docs.robinhood.com/chain/connecting/)

Uniswap's deployment registry lists Robinhood Chain mainnet entries, including a V3 `NonfungiblePositionManager` at `0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3`, plus V4-related deployments. Its V3 manager list also names other testnets, but does not list Robinhood Chain Testnet. The Uniswap Trading API's supported-chain list likewise includes Robinhood Chain mainnet (`4663`) but not testnet (`46630`). [Uniswap deployment registry](https://developers.uniswap.org/deployments) · [Supported chains](https://developers.uniswap.org/docs/trading/swapping-api/supported-chains)

The planned V3 route still needs a testnet deployment. The separate V4 route below was checked on chain `46630` against its own contracts and receipts.

## Readiness for MakerMind

At block `160764791`, both V4 contracts returned bytecode. The PositionManager reported the same PoolManager, and a successful historical transaction minted NFT `19877`. That NFT still reported `3161961432401` liquidity units. The pool reported `5161961432401` active units. This is Signet's third-party position. [Deployment source](https://github.com/aarav1656/signet/blob/main/contracts/script/rhc/RHCVenue.sol) · [Mint receipt](https://explorer.testnet.chain.robinhood.com/tx/0x81e7fc856b46cb01ff433a85dfd5694990404e2ca7eacba7bc9b400aa5b23cf9) · [Snapshot block](https://explorer.testnet.chain.robinhood.com/block/160764791)

| Testnet item | Verified value |
| --- | --- |
| EVM chain | Robinhood Chain testnet `46630` |
| V4 PoolManager | `0x8366a39CC670B4001A1121B8F6A443A643e40951` |
| V4 PositionManager | `0x58daec3116aae6D93017bAAea7749052E8a04fA7` |
| TSLA token | `0xC9f9c86933092BbbfFF3CCb4b105A4A94bf3Bd4E` · 18 decimals |
| USDG token | `0x7E955252E15c84f5768B83c41a71F9eba181802F` · 6 decimals |
| Pool ID | `0x38f88da1f16ec1ddafcb2be5b3a0ee82ea9944da87a009e9b5e6fbfb94ba384b` |

Robinhood documents a faucet for test assets. The endpoint returned HTTP `429` from this environment, so this check could verify the venue and existing position but did not obtain gas and pair assets for a MakerMind wallet. Issue #14 still needs a team-funded position and a signed V4 liquidity operation. [Robinhood Chain testnet details](https://robinhood.com/us/en/support/articles/robinhood-chain-testnet/) · [Official faucet](https://faucet.testnet.chain.robinhood.com/)

## MakerMind adapter rehearsal

The adapter builds a fixed-liquidity `MINT_POSITION` plus `SETTLE_PAIR` for the checked V4 pool. It sets exact per-token Permit2 allowances, a deadline and the expected owner. The verifier checks the sender and calldata, the pool and NFT events, and the wallet's before and after balances. On the public path it requires a finalized destination block and generates an HCS payload with the transaction hash, block hash, NFT ID and reconciliation hash. [Adapter](../packages/decision/uniswap-v4-position.mjs) · [Uniswap PositionManager](https://github.com/Uniswap/v4-periphery/blob/main/src/PositionManager.sol)

On an isolated Robinhood Chain testnet fork, a fresh wallet minted a position of `6550625171` liquidity units between ticks `226740` and `227940`. Reconciliation showed that wallet's test USDG balance going from `10000` to `7661` base units and test TSLA from `32000000000000` to `16000000001869`. A replay with altered liquidity was rejected. The fork used seeded balances. The separate public mint below then settled the same range with the owner's funded wallet. Alchemy offers a separate test-ETH faucet for eligible wallets and requires a CAPTCHA. [Alchemy faucet](https://www.alchemy.com/faucets/robinhood-testnet) · [Eligibility](https://www.alchemy.com/docs/faucets#eligibility-requirements)

Start the fork in one terminal and run the integration test in another.

```sh
anvil --fork-url https://rpc.testnet.chain.robinhood.com --chain-id 46630 --host 127.0.0.1 --port 8556
node --test packages/decision/test/uniswap-v4-fork.integration.mjs
```

On 6 December 2026 the SDK check matched the public mint calldata for NFT 1103185, all 8,411 sampled ticks and 50 amount cases. The Anvil rehearsal with a disposable PostgreSQL ledger passed the decrease, collect and increase sequence, restored liquidity to 6,550,625,171 units, and reconciled the staged mint with total exposure of 8.074001 against a 14.000000 cap. The hosted wallet-free walkthrough also rendered a HOLD and returned an authenticated live Trading API quote.

The fork test also decreases liquidity by 25%, collects seven locally seeded USDG base units, and restores the original liquidity. It checks wallet balance changes, slippage minimums and the NFT’s remaining liquidity after each operation. The seeded fees exist only in that fork. [Fork test](../packages/decision/test/uniswap-v4-fork.integration.mjs)

Once a public mint has finalized, pass its exact prepared terms and receipt hash to the verifier. A provider with historical state is required when the public endpoint can no longer answer balance reads for the surrounding blocks. Set `MAKERMIND_RHC_RPC_URL` to use another Robinhood testnet provider.

```sh
node packages/decision/verify-uniswap-v4.mjs /path/to/public-mint-plan.json 0xYOUR_TRANSACTION_HASH
```

## Preview an existing position

On the desk, open **Uniswap position** or go directly to `/desk?view=position`. The report shows the funded USDG/TSLA position, trading fees, and the block used for the balances. **Check collectible fees** simulates collection for the owner at a fresh Robinhood testnet block. The walkthrough at `/demo#uniswap` offers the same check.

Under **Preview adding or removing liquidity**, choose a 10% change. The desk shows the maximum deposit or minimum withdrawal with a 0.5% price tolerance. The quote and contract simulation use the same block. If the deposit needs tokens or owner approval, the preview names the prerequisite. These controls are read-only.

The operator CLI also prepares owner-reviewed increase, decrease and collect calls. Run this read-only example from the repository root to preview collection for the funded USDG/TSLA NFT.

```sh
jq -n '{action:"collect", owner:"0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb", tokenId:"1103185", liquidity:"0", limits:["0","0"], deadline:((now|floor)+300)}' |
  MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org node packages/decision/verify-uniswap-v4.mjs liquidity /dev/stdin
```

For an increase, supply the exact liquidity delta and maximum token inputs. For a decrease, supply the exact delta and minimum outputs. Limits are raw integers in pool order (USDG with 6 decimals, then TSLA with 18). The recipient is the NFT owner. For increases, the preflight checks balances and both allowance layers. Missing approvals use the ERC-20 and Permit2 onchain ABIs, with the action cap on each new allowance and the action deadline on each new Permit2 approval.

The approval adapter uses the `allowance` and `approve` fragments from the published Permit2 SDK ABI. These are ordinary contract reads and owner transactions. The SDK's typed-data permit would request a different authorization. To reproduce the checked-in fragments, extract `package/dist/cjs/abis/Permit2.json` from `@uniswap/permit2-sdk@1.4.1` and select the two functions by name. [Published SDK package](https://registry.npmjs.org/@uniswap/permit2-sdk/-/permit2-sdk-1.4.1.tgz) · [ABI used by the adapter](../packages/decision/abi/permit2-allowance.json)

Review `simulated`, `blockers`, `approvals`, and the unsigned `transaction` before signing. Re-run preflight after any approval or change of terms. The CLI uses public RPC reads and never broadcasts. Deployment-specific v4 storage reads stay pinned to the same block. Dashboard and replay calculations retain native BigInt tick math with SDK parity tests. [SDK adapter](../packages/decision/uniswap-sdk.mjs) · [Preflight](../packages/decision/uniswap-v4-position.mjs)

## Public funded mint and desk report

On December 4, the MakerMind owner minted position NFT `1103185` in finalized Robinhood testnet block `161016101` (block hash `0x1b2870520097f4b39f7cb0297bfbe03a3d8f169bcd1989a61c1815d2461605dc`). The mint receipt transferred `2339` USDG base units and `15999999998131` TSLA base units from the owner to the PoolManager, then minted the NFT to the owner. The range is ticks `226740` to `227940` with `6550625171` liquidity units. The mint transaction is `0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a`, and Hedera topic `0.0.11720113` records it at sequence `11`.

The dashboard reports this position read-only under **Funded USDG/TSLA** on `/desk`. It pins one block, reads the v4 position key and NFT salt, computes uncollected fees from fee-growth state, sums five attributable gas receipts and compares the LP with the actual opening deposit. The SaucerSwap position and the combined live desk total are in the [funded desk report](FUNDED_DESK_REPORT.md); the Robinhood method and a reproducible sample are in the [Robinhood position report](DESK_POSITION_REPORT.md).

[Mint receipt](https://explorer.testnet.chain.robinhood.com/tx/0x11f1abd00e867df8a466d0bd165b7a3e4125ec3c49d21e492bbbff9b2f9f124a) · [Position NFT](https://explorer.testnet.chain.robinhood.com/token/0x58daec3116aae6d93017baaea7749052e8a04fa7/instance/1103185) · [HCS audit message](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/11)

```sh
MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org \
  node packages/decision/reproduce-robinhood-position.mjs
```

The script reconciles the receipt, reproduces the opening state at block `161016101` and prints a current snapshot. The public RPC serves current reads but not the historical opening state; use a historical-state provider for the opening check.

## Hedera publication and verification

The fixture records the exact terms, wallet balances and published message. [Mint evidence](../packages/decision/fixtures/robinhood-uniswap-mint.json)

To publish, the Hedera testnet topic publisher (`0.0.11719995`) submits the compact UTF-8 JSON of the evidence file’s `hcs` object to the MakerMind decision audit topic (`0.0.11720113`) using the Hiero SDK’s `TopicMessageSubmitTransaction`. The topic submit key matches the publisher account key. The message references the destination chain, transaction, block, pool, manager, NFT and reconciliation digest. [Testnet topic](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113) · [Publisher account](https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.11719995)

Hedera reached consensus on sequence `11` at `1796412255.045085169`. Mirror Node identifies payer `0.0.11719995`. The decoded bytes match the canonical `UniswapV4Mint` message and its digest of the finalized reconciliation. [HCS receipt](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/11)

From the repository root, preview the publication against finalized historical state and the current Hedera topic. The command prints the message and any matching Mirror Node record.

```sh
export MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org
node packages/decision/publish-uniswap-mint.mjs preview
```

In the publisher’s shell, load its ECDSA signing key into `MAKERMIND_EXECUTOR_KEY` from its existing secret store, then run the following command. It caps the fee at 1 test HBAR and prints the verified message URL after indexing.

```sh
node packages/decision/publish-uniswap-mint.mjs submit
```

For an interactive zsh session, run `zsh packages/decision/publish-uniswap-mint.zsh` from the repository root. It sets the archive RPC default and prompts for the publisher key with input hidden when the key is absent from the environment.

If submission is interrupted, run `preview` to check the topic. A retry on the same machine reuses the saved transaction ID under `$XDG_STATE_HOME/makermind` (default `~/.local/state/makermind`). If that ID expires, check its status on Hedera and the topic for the message before clearing the printed ID file for a fresh attempt.

## Ethereum mainnet market reads

From a server with `UNISWAP_API_KEY`, run `npm run uniswap:quote -- ethereum-weth-usdc 0.001 SELL_BASE` to sell 0.001 WETH or `npm run uniswap:quote -- ethereum-weth-usdc 2 BUY_BASE` to spend 2 USDC. Both commands request a quote only. The adapter checks the returned Classic route, exact input, tokens and chain. It retrieves the quoted block from Ethereum and reports its timestamp, hash and observation expiry. Gas is reported separately from gross token output. [Uniswap quote API](https://developers.uniswap.org/docs/api-reference/aggregator_quote)

The desk backend returns the sell quote in `ethereumTradingQuote` at `/api/desk/chain?asset=eth`. To publish a real v3 position there, set `MAKERMIND_ETHEREUM_POSITION_ID` to the NFT serial and `MAKERMIND_ETHEREUM_LP_CUSTODIAN` to the expected owner or custody contract. The `ethereumPosition` result checks ownership, the USDC/WETH pair and the factory pool for the NFT's fee tier at one block. It reports underlying token amounts and the separately recorded tokens owed in base units. A custody mismatch omits inventory. Blank settings report `not-configured`. [Ethereum v3 deployment addresses](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-ethereum-deployments)

For a historical comparison, run `npm run uniswap:position -- <token-id> <custodian> <mint-tx-hash> <decimal-block>`. Omitting the block pins the current head when the command starts. The command checks uninterrupted custody and reconciles the NFT's increases, decreases, actual pool payouts and current collectible balance. It values deposits and the resulting inventory at the same terminal pool price. `valuation.flows` lists USDC and WETH raw amounts in that order. The report links the contributing transaction hashes and reports a signed difference in USDC base units before costs and after attributable position-manager gas. Separate wallet approvals, bridges and data purchases require their own receipts for a portfolio-wide net figure. An incomplete history or unallocatable gas produces a nonzero exit and leaves the unavailable result empty.

Set `MAKERMIND_ETHEREUM_RPC_URL` in the server environment to use your own Ethereum mainnet archive provider. The Ethereum pool reader, Trading API block check and LP report use this endpoint. For historical accounting it must serve state and NFT logs back to the mint block. The default is the public Ethereum endpoint at PublicNode.
