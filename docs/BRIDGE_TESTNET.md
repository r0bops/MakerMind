# Bridge custody and testnet routes

The LayerZero V2 endpoint check reads chain IDs, EIDs, endpoint bytecode, send and receive libraries, DVNs, and the configured executor on each testnet. On 4 December 2026 all six directed paths were configured. Each default used one required DVN, identified in LayerZero's registry as LayerZero Labs. The Hedera–Robinhood defaults specified one confirmation in each direction. The two paths originating from Sepolia specified two source confirmations. These are deployment and configuration checks. Delivery depends on the token peers, relayer and funded send. [LayerZero deployment registry](https://metadata.layerzero-api.com/v1/metadata/deployments)

| Network                 | EVM chain ID | LayerZero EID | Endpoint                                     |
| ----------------------- | -----------: | ------------: | -------------------------------------------- |
| Hedera testnet          |          296 |         40285 | `0xbd672d1562dd32c23b563c989d8140122483631d` |
| Robinhood Chain testnet |        46630 |         40451 | `0x3acaaf60502791d199a5a5f0b173d78229ebfe32` |
| Sepolia                 |     11155111 |         40161 | `0x6edce65403992e310a62460808c4b910d972f10f` |

## Public round trip, 6 December 2026

A test token moved from a vault on Robinhood Chain testnet to a vault on Hedera testnet and back, over LayerZero V2. Each transfer was approved by the vault owner for exact terms and sent by a separate, restricted executor key. Both deliveries took 44 seconds from source block to destination block.

| Leg                      |    Amount | Owner approval                                                                                                                      | Executor send                                                                                                                       | Delivery                                                                                                                            |     LayerZero fee |
| ------------------------ | --------: | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------: |
| Robinhood Chain → Hedera | 50 mmbUSD | [`0x89f5d894…`](https://explorer.testnet.chain.robinhood.com/tx/0x89f5d8943793923de249b8c8df192240548978f09ec77cf8fdb03adf8b2c99cd) | [`0xdb623055…`](https://explorer.testnet.chain.robinhood.com/tx/0xdb623055820c4c132674d4b3e45924dd91b73b6fd30bca83a1a9db97d361c8b7) | [`0xe38f61cc…`](https://hashscan.io/testnet/transaction/0xe38f61cc0f4b1b02a25a759eae14de99382dc8dc5677883d50272801a2041465)         | 0.000144 test ETH |
| Hedera → Robinhood Chain | 20 mmbUSD | [`0x457a8d7d…`](https://hashscan.io/testnet/transaction/0x457a8d7d9de06eec2c4a603fadca991ac3ce67c900bcf4ab8602d4baf51fccb3)         | [`0x9df74bee…`](https://hashscan.io/testnet/transaction/0x9df74bee643bcbcf9db2b5b487b6405f94c7b3f89fd55accfa3f4d28d2a04a19)         | [`0x116be2e5…`](https://explorer.testnet.chain.robinhood.com/tx/0x116be2e5d0b6bbb45f66e302bc8649cbd34e3e424018452631552313cfb65814) |  0.3931 test HBAR |

LayerZero Scan shows both messages as delivered: [Robinhood Chain → Hedera](https://testnet.layerzeroscan.com/tx/0xdb623055820c4c132674d4b3e45924dd91b73b6fd30bca83a1a9db97d361c8b7) · [Hedera → Robinhood Chain](https://testnet.layerzeroscan.com/tx/0x9df74bee643bcbcf9db2b5b487b6405f94c7b3f89fd55accfa3f4d28d2a04a19). After the round trip the Robinhood vault holds 70 mmbUSD and the Hedera vault holds 30, from a starting inventory of 100 on Robinhood Chain.

| Contract              | Hedera testnet                                                                                                                                                                                              | Robinhood Chain testnet                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Bridge token (OFT)    | [`0x37bf879d35653e29e4164472fadc01129283cb24`](https://hashscan.io/testnet/contract/0x37bf879d35653e29e4164472fadc01129283cb24), HTS token [`0.0.11754724`](https://hashscan.io/testnet/token/0.0.11754724) | [`0x82d2e3d41f1a915bd4319b4e090b4202b20cd4e0`](https://explorer.testnet.chain.robinhood.com/address/0x82d2e3d41f1a915bd4319b4e090b4202b20cd4e0) |
| `BridgeTransferVault` | [`0x24349b9d3bffd5537075b0664c6ca4e549fbd906`](https://hashscan.io/testnet/contract/0x24349b9d3bffd5537075b0664c6ca4e549fbd906)                                                                             | [`0xfee7c89ed50ff9cc17e59516de626c80893a617b`](https://explorer.testnet.chain.robinhood.com/address/0xfee7c89ed50ff9cc17e59516de626c80893a617b) |
| Restricted executor   | `0x42c488e89a876405ed2138af3082587fa7d63fe5`                                                                                                                                                                | the same key                                                                                                                                    |

What this run covers, and what it does not:

- **Covered:** the HTS-backed connector on Hedera and the standard OFT on Robinhood Chain, peers and enforced receive options, both vaults fixed to each other, HTS association of the Hedera vault, owner approval and executor submission on each side, and delivery in both directions.
- **Seeded on Robinhood Chain, not Sepolia.** No funded Sepolia wallet was available, so the token's initial supply was minted on Robinhood Chain and the Sepolia contracts were not deployed. The vaults route to one remote chain each.
- **No exposure ledger.** The transfers were approved and sent directly through the vaults. The PostgreSQL reservation steps (`submit`, `reconcile`) were not part of this run.
- **A mock token.** mmbUSD is a test token issued for this run. It is not the token in the funded SaucerSwap pool.

Check the run against public receipts. The command uses the same settlement verifier as the executor and needs no keys:

```sh
MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org npm run bridge:verify
```

The verifier reads contract state at the block of each receipt. The public Robinhood Chain RPC does not serve past state, so point `MAKERMIND_RHC_RPC_URL` at an RPC that does. Both legs returned `delivered` with `elapsedSeconds: 44` once the Robinhood Chain blocks were finalized, about 25 minutes after the sends.

The recorded plans, hashes and addresses are in [`fixtures/layerzero-bridge-run.json`](../packages/decision/fixtures/layerzero-bridge-run.json).

## Owner controls

The bridge vault holds one asset. Its constructor fixes each recipient vault and OFT peer by EID. The owner approves the destination chain, token amount, minimum received, native fee cap, deadline and relay options for a single nonce. The executor can use that approval once. The vault checks that the OFT peer still matches, derives the recipient from its fixed route, pays the quoted fee, and clears any token allowance after sending. The owner retains recovery and executor revocation. Hedera receiving vaults associate with the HTS asset before inbound delivery. [Bridge vault](../packages/foundry/contracts/BridgeTransferVault.sol)

The exposure budget reserves the transfer's upper-bound USD value before signing. A successful source receipt reports **in transit** and keeps that amount reserved. The verifier matches the source calldata, vault event and OFT GUID with the finalized destination event for the named vault. It checks base-unit conversion across both OFTs and records elapsed block time. Only a verified destination delivery or a finalized source revert releases the bridge reservation. [Settlement verifier](../packages/decision/layerzero-bridge.mjs) · [PostgreSQL integration test](../packages/decision/test/bridge-exposure.integration.mjs)

The Hedera contract fee cap uses tinybars. A sender using the JSON-RPC Relay multiplies the native fee value by 10¹⁰ to transmit it in weibars. The receipt verifier applies the same conversion. [Hedera developer guidance](https://github.com/hashgraph/hedera-docs/blob/main/skill.md)

## Hedera token choice and delivery status

SaucerSwap V2's pool constructor associates both assets through HTS and requires that association to succeed. The Hedera side uses the HTS-backed OFT connector with six local decimals to keep the mock supply within HTS's signed 64-bit base units. A public test using this exact connector asset in the pool is still pending. [SaucerSwap pool source](https://github.com/saucerswaplabs/saucerswaplabs-v2-core/blob/master/contracts/UniswapV3Pool.sol#L104-L115) · [HTS association helper](https://github.com/saucerswaplabs/saucerswaplabs-v2-core/blob/master/contracts/libraries/AssociateHelper.sol) · [Scaffold HBAR connector](https://github.com/hedera-dev/scaffold-hbar/blob/9bda040d6ba377766696e3c96c7b98e893dfacee/packages/foundry/contracts/layerzero/hts/HTSConnector.sol) · [Hedera supply limit](https://github.com/hashgraph/hedera-protobufs/blob/main/services/basic_types.proto)

The configured default relayer is the first route to exercise. The scaffold also provides a team-operated relay for an isolated test setup, and Axelar lists a separate Robinhood testnet configuration. The public Hedera and Robinhood Chain deployments, vault peer setup and a measured round trip are recorded under [Public round trip](#public-round-trip-6-december-2026). The Sepolia leg is pending a funded Sepolia wallet. [Scaffold relay](https://github.com/hedera-dev/scaffold-hbar/blob/9bda040d6ba377766696e3c96c7b98e893dfacee/packages/nextjs/app/api/bridge/layerzero/relay/route.ts) · [Axelar deployment reference](https://docs.axelar.dev/infrastructure/network/chains-and-contracts)

## Prepare and wire the token contracts

Build the pinned Scaffold HBAR and LayerZero contracts into a new local artifact directory. The build verifies the Scaffold source blobs, compiles with Solidity 0.8.24, and sets the Hedera connector to six decimals. Sepolia and Robinhood use 18 local decimals and the same six shared decimals.

```sh
bash packages/decision/build-bridge-tokens.sh /tmp/makermind-bridge-artifacts
node packages/decision/bridge-testnet.mjs token-deployment token-deployment.json /tmp/makermind-bridge-artifacts
node packages/decision/bridge-testnet.mjs token-wiring deployed-tokens.json
```

Set `name`, `symbol`, `seedShared`, `htsCreateHbar` and `chains` in `token-deployment.json`. Use decimal strings for `seedShared` in six-decimal token units and `htsCreateHbar` in whole test HBAR. Give each EID `40161`, `40285` and `40451` its `owner` and `deployer` address under `chains`. The command reads pending nonces, checks the endpoint, and returns creation transactions and predicted addresses. Submit through the configured testnet deployers and check the receipts. The deployer needs gas in addition to the constructor value.

Under `chains` in `deployed-tokens.json`, give each EID its confirmed `adapter` and `owner` address and set `receiveGas` as a decimal string. Include the gas for minting and transferring HTS tokens on Hedera. Apply the returned owner transactions and run `token-wiring` again. All three `ready` fields should be true before funding. The command checks peer addresses, Type 3 receive options and the effective default LayerZero libraries and policies.

Run `bridge-testnet.mjs deployment` with the confirmed OFTs and fresh deployer nonces to prepare the vault transactions. Set the restricted executor in each deployed vault and associate the Hedera vault with the HTS token. Deployment mints the configured seed on Sepolia. Use a small Sepolia OFT transfer to seed the Hedera vault, then transfer from Hedera to Robinhood and back to Hedera. Measure each delivery from its source and destination receipts. In the isolated rehearsal, the compiled OFTs and vaults reconciled both directions with simulated HTS and LayerZero delivery. [Bridge issue and evidence](https://github.com/r0bops/MakerMind/issues/36#issuecomment-7401594389)

## Submit and recover an approved transfer

Generate the owner transaction with `bridge-testnet.mjs approve plan.json` and confirm its receipt. Put the same `plan` in `reservation.json` alongside the exposure ledger's `owner`, a unique `id`, the current `valuation` identifier, and `amount` in USD micro-units. Use the source vault owner's EVM address or its Hedera account ID as the ledger owner. Set `MAKERMIND_BRIDGE_ACTIVITY_DATABASE_URL` to the shared ledger and `MAKERMIND_BRIDGE_EXECUTOR_KEY` to the restricted source testnet signer in your local environment.

```sh
node packages/decision/bridge-testnet.mjs submit reservation.json
node packages/decision/bridge-testnet.mjs reconcile reservation.json "$makermind_source_hash"
node packages/decision/bridge-testnet.mjs discover plan.json "$makermind_source_hash"
node packages/decision/bridge-testnet.mjs reconcile reservation.json "$makermind_source_hash" "$makermind_destination_hash"
```

Use the `sourceHash` returned by `submit`. If the RPC loses the response, repeat `submit` with the same reservation file. The ledger keeps the original signed transaction and checks its hash before any retry. A missing receipt retains the reservation. Delivery or a verified source revert releases it.

`discover` verifies the finalized source receipt and queries LayerZero Scan testnet for the matching source hash, GUID and direction. While Scan is indexing or reports pending delivery, the command reports `in-transit` with `scanStatus`. When Scan supplies a delivery hash, `discover` verifies the finalized destination receipt and reports `destinationHash` and `elapsedSeconds`. Use that hash with `reconcile` to update the ledger. During a Scan outage, you can pass an independently located destination hash directly to `reconcile`. [LayerZero Scan API example](https://github.com/LayerZero-Labs/devtools/blob/main/examples/oft-solana/tasks/solana/endpoint/burn.ts)

## Settlement RPC preflight

Run `node packages/decision/check-layerzero-testnets.mjs --settlement` before funding a round trip. It checks the chain ID and finalized header, then reads the endpoint EID at a numbered block ten blocks before the finalized head. The output includes that block's hash and timestamp for each chain. The probe exits nonzero if any RPC cannot serve the historical state. A passing result covers the sampled blocks.

The public Robinhood testnet endpoint returned a finalized header in the 4 December 2026 check but answered one historical `eth_call` with `historical state ... is not available`. Other samples passed, including block `0x995cc9f` at `03:27:40 UTC`. If historical state is unavailable, use a Robinhood testnet archive RPC. Set `MAKERMIND_RHC_RPC_URL` for the preflight and supply the same RPC to the settlement verifier. Keep the bridge reservation until the verifier can check the actual receipt blocks. [Robinhood archive endpoint guidance](https://docs.robinhood.com/chain/connecting/)

```sh
node packages/decision/check-layerzero-testnets.mjs
node packages/decision/check-layerzero-testnets.mjs --settlement
forge test --root packages/foundry --match-contract BridgeTransferVaultTest
MAKERMIND_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres npm run test:budget --prefix packages/decision
```
