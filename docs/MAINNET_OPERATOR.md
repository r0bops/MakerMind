# Mainnet operator guide

The first configuration uses SaucerSwap V2 WETH/USDC in an owner-controlled Hedera MandateVault and a Uniswap v3 WETH/USDC NFT in the owner's Ethereum wallet. Both venues use pre-funded inventory. The restricted executor can act on the Hedera vault after exact approval. The Ethereum owner signs the position-manager call. The two legs settle separately.

The team’s Hedera mainnet owner is [0.0.10979548 on HashScan](https://hashscan.io/mainnet/account/0.0.10979548). Its public swap receipts and the paper desk’s 19-step inventory simulation are recorded in the [mainnet evidence](../README.md#mainnet-pilot-and-simulation). The two-venue procedure below describes the owner-signed pilot workflow.

## Read the markets

```sh
npm run --silent mainnet:setup
```

This command checks chain IDs 295 and 1, the manager and factory, the registered pool, token order and decimals, fee tier, live tick and liquidity. It reads each venue at one numbered block and checks its hash again before returning. Timestamped Kraken ETH/USD and USDC/USD trades qualify the two pool prices. A stale input or a divergence over 50 basis points stops preparation. RPC overrides are `MAKERMIND_HEDERA_MAINNET_RPC_URL` and `MAKERMIND_ETHEREUM_RPC_URL`. [SaucerSwap deployments](https://docs.saucerswap.finance/developers/contracts.md) · [Uniswap Ethereum deployments](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-ethereum-deployments)

The unsigned rehearsal uses $25 per selected position and $5 per resize, valued in USD from both trades. Token amounts use six decimals for USDC, eight for Hedera WETH and eighteen for Ethereum WETH. Network fees use native currency. The cap calculations cover the principal in the selected actions. For a two-venue move the PostgreSQL reservation counts the principal in both selected NFTs and the maximum destination deposit together.

## Configure your own accounts in the scaffold

Run `npm run setup:browser`, open [Wallet setup](http://127.0.0.1:4186/wallet), and select **Mainnet**. Enter the Hedera owner and separate restricted executor using their public account IDs or EVM addresses. Under **Two-venue mainnet pilot**, enter the public Ethereum wallet that will hold the Uniswap NFT. The wallet check resolves the Hedera EVM aliases from Mirror Node. You can enter the owner's expected alias to check it. **Check wallets and continue** saves the settings in the generated project's private, gitignored `.makermind/operator.json`.

For terminal setup use `npm run setup:operator -- --network mainnet` interactively. For automation the same fields are `--owner`, `--agent-account`, `--ethereum-owner` and optional `--owner-alias`. The Ethereum address selects the two-venue pilot.

Build the vault with `npm run foundry:build`, then run `npm run --silent mainnet:setup -- --operator` to recheck the accounts and markets and prepare the unsigned vault deployment. For further steps, pass an action file after `--operator` containing the vault, NFT and position terms described below. The saved profile supplies the wallet addresses and rejects conflicting addresses in the action file. Prepare the unsigned audit topic with `npm run --silent mainnet:audit -- topic --operator`.

## Prepare ownership and liquidity

Build the pinned vault with `npm run foundry:build`. Run `npm run --silent mainnet:setup -- /private/owner-config.json` using the public addresses in your private config. The output contains unsigned calldata, the observation blocks, the evidence digest and the expiry. The following JSON shows the input shape. Replace placeholders, choose ticks on each pool's spacing, and set a future Unix deadline in seconds.

```json
{
  "hedera": { "owner": "<Hedera mainnet EVM owner address>" },
  "ethereum": {
    "owner": "<Ethereum owner address>",
    "tickLower": 203000, "tickUpper": 204800,
    "usdcMaxRaw": "2000000", "wethMaxRaw": "1000000000000000",
    "slippageBps": 10, "deadline": 0
  }
}
```

1. With only `hedera.owner`, the command prepares the MandateVault deployment. The constructor fixes the owner, both tokens, the SaucerSwap NFT collection and manager, and the 0.15% pool fee. Inspect the transaction, confirm the network fee in the wallet, and retain the receipt if deploying.
2. Supply the deployed `hedera.vault`, separate `hedera.executor` and `hedera.heartbeatSeconds`. The command checks the deployed runtime against the compiled contract and verifies every immutable through its getter. It prepares asset association, executor setup and heartbeat calls as applicable. Fund the scheduled-call fees. Verify an actual heartbeat expiry and owner withdrawal before allocating LP capital.
3. To prepare the first SaucerSwap mint, provide `hedera.mint` containing `tickLower`, `tickUpper`, `usdcMaxRaw`, `wethMaxRaw`, `slippageBps`, `deadline` and `feeTinybars`. The last field is a decimal string with the exact protocol payment the executor will attach. Set the deadline within the heartbeat. The command checks token balances and allowances and prepares the owner's exact approvals. It simulates the current authorization stage. Keep the original calldata and digest when an approval is pending.
4. For Ethereum, the v3 SDK derives the desired amounts and positive minimums. Approve only the two exact token amounts in the output. A different existing allowance is first reset to zero. Rerun against the current state and check the status, recipient, caps and expiry before signing. For an increase, add the existing NFT serial as the string `ethereum.tokenId`; the reader verifies its custodian and reuses its current ticks.
5. For an Ethereum withdrawal set `ethereum.action` to `decrease` and give `owner`, `tokenId`, `reductionBps`, `slippageBps` and `deadline`. The call atomically decreases liquidity and collects to the verified owner. A 100% decrease leaves the empty NFT available for historical accounting. The $5 rehearsal resize cap also applies to this command. The owner's ordinary withdrawal rights remain available directly on the contracts.

## Rehearse a move

Supply `rebalance: true`, the Hedera vault fields and `hedera.reduction` containing the LP `serial` as a string, `reductionBps`, `slippageBps` and a common `deadline`. Supply an existing funded Ethereum NFT, idle token caps and the same deadline in `ethereum`. Choose a common deadline inside the 120-second freshness window of all observed blocks and trades. The command checks the source custody, reduction nonce and heartbeat, simulates the approval or exact approved execution, and bounds each destination token by the minimum protected source proceeds. The resulting proposal binds each complete transaction and both blocks. A pending approval for different terms stops the rehearsal.

The proposal alone grants no signing authority. Set `MAKERMIND_MAINNET_EXPOSURE_DATABASE_URL` to the private pilot ledger. Enable `reviewAgents` and pass `--reserve` after the owner-config path to reserve against both verified positions before signing. The command saves the exact report in the same database transaction as the reservation. An outstanding move prevents a new valuation from freeing its headroom. Recover the saved report with `npm run --silent mainnet:reconcile -- recover mainnet-pilot:<lowercase-hedera-owner-address> <move-id>`. The move ID is `move:<lowercase-vault-address>:<serial>:<nonce>`.

Set `reviewAgents: true` to run the Jev Analyst and independent Gemini Risk Officer through the configured OpenCode Go account when the Quant score is positive. Quant compares the proposed move with keeping the source LP and idle destination tokens under one move to the independent price. It charges foregone source fees and a network fee envelope on both chains and assumes zero future destination fees. This is a scenario comparison. A nonpositive result returns HOLD. An unavailable reviewer, conflicting safety answer or expired proposal prevents reservation. A positive review requests the owner's decision. Keep the original Hedera minimums in `hedera.reduction.minimum` or `hedera.mint.minimum` to recheck a pending approval against a new block. The command rejects them if they fall outside the current slippage limits.

Once the transactions have settled, run `npm run --silent mainnet:reconcile -- <saved-report.json> <approval-hash> <reduction-hash> <ethereum-increase-hash> --ledger`. The verifier checks the canonical finalized blocks, senders, recipients, calldata, success, ordered approval, nonce, minimum proceeds and actual deposit. It credits the destination and closes its reservation atomically. Repeating reconciliation with the same receipts is safe. The previous source principal remains charged until the next verified snapshot. Preserve both receipts, gas, any paid data, rejected decisions and the terminal valuation. For the Ethereum comparison run `npm run uniswap:position -- <serial> <custodian> <mint-hash> <terminal-block>`.

## Reproduce the Ethereum fork run

Start a disposable local fork with `anvil --host 127.0.0.1 --port 18663 --chain-id 1 --fork-url "$MAKERMIND_ETHEREUM_RPC_URL" --fork-block-number 26571109`. In a second shell, run `node --test packages/decision/test/mainnet-ethereum-fork.integration.mjs`. The test wraps locally allocated ETH, buys USDC, approves exact amounts, mints a position, increases it and closes it. It checks all three position receipts and reconciles gas-adjusted returns against holding. The test requires a loopback Anvil fork and uses its local account.

## Prepare the mainnet audit topic

```sh
npm run --silent mainnet:audit -- topic <mainnet-owner-id> <mainnet-executor-id>
npm run --silent mainnet:audit -- proposal /private/rehearsal.json
HEDERA_NETWORK=mainnet npm run record -- open <topic-id> <sequence>
```

The first command reads both public account keys and creates unsigned topic-creation bytes with the owner as admin and renewal payer and the executor as submit key. The proposal command verifies the live topic and payer and uses `MAKERMIND_MAINNET_AUDIT_SIGNING_KEY` locally for the record signature. Set `MAKERMIND_MAINNET_AUDIT_TOPIC`, `MAKERMIND_MAINNET_AUDIT_EXECUTOR`, the owner's `MAKERMIND_RECORD_KEY`, and distinct private file paths in `MAKERMIND_RECORD_STORE` and `MAKERMIND_RECORD_BACKUP`. Store the backup on a separate durable volume and retain the decryption key independently. Both copies must decrypt successfully before unsigned submission bytes are returned. The transaction uses a fixed ID and a maximum fee of 1 HBAR. Retain that ID for reconciliation. The encrypted record is a proposal. A risk verdict, owner approval and settlement each need their own evidence.
