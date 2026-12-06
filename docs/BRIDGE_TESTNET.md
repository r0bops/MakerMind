# Bridge custody and testnet routes

The LayerZero V2 endpoint check reads chain IDs, EIDs, endpoint bytecode, send and receive libraries, DVNs, and the configured executor on each testnet. On 4 December 2026 all six directed paths were configured. Each default used one required DVN, identified in LayerZero's registry as LayerZero Labs. The Hedera–Robinhood defaults specified one confirmation in each direction. The two paths originating from Sepolia specified two source confirmations. These are deployment and configuration checks. Delivery depends on the token peers, relayer and funded send. [LayerZero deployment registry](https://metadata.layerzero-api.com/v1/metadata/deployments)

| Network                 | EVM chain ID | LayerZero EID | Endpoint                                     |
| ----------------------- | -----------: | ------------: | -------------------------------------------- |
| Hedera testnet          |          296 |         40285 | `0xbd672d1562dd32c23b563c989d8140122483631d` |
| Robinhood Chain testnet |        46630 |         40451 | `0x3acaaf60502791d199a5a5f0b173d78229ebfe32` |
| Sepolia                 |     11155111 |         40161 | `0x6edce65403992e310a62460808c4b910d972f10f` |

## Public round trip, 6 December 2026

A test token, mmbUSD, moved between bridge vaults on Hedera testnet, Robinhood Chain testnet and Ethereum Sepolia over LayerZero V2. Every transfer was approved by the vault owner for exact terms and sent by a separate, restricted executor key. All six routes between the three chains were delivered, and all nine transfers pass the settlement verifier.

**Three-chain vaults.** Each vault routes to both other chains.

| Route                       | mmbUSD | Owner approval                                                                                                                      | Executor send                                                                                                                       | Delivery                                                                                                                            |  Time | LayerZero fee |
| --------------------------- | -----: | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----: | ------------: |
| Robinhood Chain → Sepolia ¹ |     40 | [`0x876ca847…`](https://explorer.testnet.chain.robinhood.com/tx/0x876ca847ce8b70d9033d1fe743ae4c009004b01f46d4cc533314580f51a75ae2) | [`0x08a0a4cd…`](https://explorer.testnet.chain.robinhood.com/tx/0x08a0a4cd77c087ff4f33e7449f3087947d008f7c5ee0731fec3b46dd17600bf1) | [`0x67f5d898…`](https://sepolia.etherscan.io/tx/0x67f5d8981d5a252c633f07f5d8699d843621b060991f01e8294979a0db536155)                 | 641 s |  0.000101 ETH |
| Sepolia → Hedera            |     25 | [`0xdc48c830…`](https://sepolia.etherscan.io/tx/0xdc48c830f7faa0122f9011a59e00aecf1fe7dd8649146007c4ade9e103822a73)                 | [`0x950b8b3c…`](https://sepolia.etherscan.io/tx/0x950b8b3cff20af5cbd685c5948285e9de39c851f974188f2f33a8b9e3b77a9b9)                 | [`0xe3c7ae52…`](https://hashscan.io/testnet/transaction/0xe3c7ae52e3cb0309196e0981c1484ef271758fdff811d1b2cc157a54a3342f5b)         | 101 s |  0.000144 ETH |
| Hedera → Robinhood Chain    |     10 | [`0x4e709f96…`](https://hashscan.io/testnet/transaction/0x4e709f96aea0789517580dd8b7da8cedd0e2ee74ddae05673259dd8aaab283c5)         | [`0xd0154a23…`](https://hashscan.io/testnet/transaction/0xd0154a238344bd32a2ae9e8e3b58b04c205472988b00f9d8b7da3cd5ad88443f)         | [`0xfc0f2fe0…`](https://explorer.testnet.chain.robinhood.com/tx/0xfc0f2fe0555fec71c38d408cff7176220bb69c3054c788fa991fc04a615d9557) |  50 s | 0.393105 HBAR |
| Robinhood Chain → Hedera    |     10 | [`0x9e8ccbe6…`](https://explorer.testnet.chain.robinhood.com/tx/0x9e8ccbe6577102393567f129bc888f665ad1a0e6cc8bb8cce085e12396be0ab8) | [`0x6d0e3d24…`](https://explorer.testnet.chain.robinhood.com/tx/0x6d0e3d24c25d2f666ad805a7047db7e67f87afe3005fe49e27299b0e2e27ca24) | [`0xfb15b55f…`](https://hashscan.io/testnet/transaction/0xfb15b55fc825d8336ac80b3557a5349aeed711dc6d6dd78110f4efa2c7be8066)         |  46 s |  0.000144 ETH |
| Hedera → Sepolia            |     10 | [`0x3f2f5fca…`](https://hashscan.io/testnet/transaction/0x3f2f5fca5876e079e56feef0e79e9113f618e9a2fe1d62c63dd78154c2dd6a6c)         | [`0x079ab365…`](https://hashscan.io/testnet/transaction/0x079ab36516a942c134c40b433cbbfb2268aa8e19160d479a732a663fb947f96c)         | [`0xbe69ef71…`](https://sepolia.etherscan.io/tx/0xbe69ef715bc5d8a45d9d6829ed2964912e57caae65c9e719ad1665fef9de15f2)                 | 135 s | 2.125937 HBAR |
| Sepolia → Robinhood Chain   |     10 | [`0x72f06ca2…`](https://sepolia.etherscan.io/tx/0x72f06ca2c68dd77fc4ecc13d9abd12d3e2704f141b5753cb23816a1bcd9f4dbe)                 | [`0x84f00b25…`](https://sepolia.etherscan.io/tx/0x84f00b250c7e3636f35bae64a300cba69c8de765d661285e9c0a81672af5d081)                 | [`0x7b0041b0…`](https://explorer.testnet.chain.robinhood.com/tx/0x7b0041b0ada8d2e2c6e84e18be00e78dde599937826ea1d5e4ebc188f07fbbad) |  64 s |  0.000106 ETH |
| Robinhood Chain → Sepolia   |     10 | [`0x8a7bdd27…`](https://explorer.testnet.chain.robinhood.com/tx/0x8a7bdd276ace7011f9aa9981cd77b7fa45699ae26292478f23f7b1d864cf22a3) | [`0x687d9fc0…`](https://explorer.testnet.chain.robinhood.com/tx/0x687d9fc08ba379d7784b8184aaa46a47f7a90c827f44959124e56358a59c9dc7) | [`0xbb96d7b3…`](https://sepolia.etherscan.io/tx/0xbb96d7b3884d8ffe4e54322f976563bfd32066bd6117f9d43e0d74c32c07bf99)                 | 125 s |  0.000101 ETH |

¹ The first transfer into Sepolia was sent and verified by LayerZero, but the executor's delivery ran out of gas: the token's receive gas for Sepolia was set to 200,000 and Sepolia needed about 370,000. We delivered that message by calling `lzReceive` on the Sepolia endpoint ourselves, then raised the Sepolia receive gas to 600,000 on the Hedera and Robinhood Chain tokens. The last row repeats the same route with automatic delivery.

**Two-chain vaults.** The first run, before a Sepolia wallet was funded. Each vault routes to the one other chain.

| Route                    | mmbUSD | Owner approval                                                                                                                      | Executor send                                                                                                                       | Delivery                                                                                                                            | Time | LayerZero fee |
| ------------------------ | -----: | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---: | ------------: |
| Robinhood Chain → Hedera |     50 | [`0x89f5d894…`](https://explorer.testnet.chain.robinhood.com/tx/0x89f5d8943793923de249b8c8df192240548978f09ec77cf8fdb03adf8b2c99cd) | [`0xdb623055…`](https://explorer.testnet.chain.robinhood.com/tx/0xdb623055820c4c132674d4b3e45924dd91b73b6fd30bca83a1a9db97d361c8b7) | [`0xe38f61cc…`](https://hashscan.io/testnet/transaction/0xe38f61cc0f4b1b02a25a759eae14de99382dc8dc5677883d50272801a2041465)         | 44 s |  0.000144 ETH |
| Hedera → Robinhood Chain |     20 | [`0x457a8d7d…`](https://hashscan.io/testnet/transaction/0x457a8d7d9de06eec2c4a603fadca991ac3ce67c900bcf4ab8602d4baf51fccb3)         | [`0x9df74bee…`](https://hashscan.io/testnet/transaction/0x9df74bee643bcbcf9db2b5b487b6405f94c7b3f89fd55accfa3f4d28d2a04a19)         | [`0x116be2e5…`](https://explorer.testnet.chain.robinhood.com/tx/0x116be2e5d0b6bbb45f66e302bc8649cbd34e3e424018452631552313cfb65814) | 44 s | 0.393105 HBAR |

Times are from the source block to the destination block. Fees are in testnet currency.

| Contract           | Hedera testnet                                                                                                                                                                                              | Robinhood Chain testnet                                                                                                                         | Ethereum Sepolia                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Bridge token (OFT) | [`0x37bf879d35653e29e4164472fadc01129283cb24`](https://hashscan.io/testnet/contract/0x37bf879d35653e29e4164472fadc01129283cb24), HTS token [`0.0.11754724`](https://hashscan.io/testnet/token/0.0.11754724) | [`0x82d2e3d41f1a915bd4319b4e090b4202b20cd4e0`](https://explorer.testnet.chain.robinhood.com/address/0x82d2e3d41f1a915bd4319b4e090b4202b20cd4e0) | [`0xdf72aa166536d0c452295f2b1a8a328e8f55ad15`](https://sepolia.etherscan.io/address/0xdf72aa166536d0c452295f2b1a8a328e8f55ad15) |
| Three-chain vault  | [`0x1375ecae7f9c790abebd8021364cd3d01eca2dbd`](https://hashscan.io/testnet/contract/0x1375ecae7f9c790abebd8021364cd3d01eca2dbd)                                                                             | [`0x5ab9e594e527e0cbf690f6ccc0693e4aa2b6ea96`](https://explorer.testnet.chain.robinhood.com/address/0x5ab9e594e527e0cbf690f6ccc0693e4aa2b6ea96) | [`0x87bca9ccaf4326187d73ac79f18316c5bb5cb7e9`](https://sepolia.etherscan.io/address/0x87bca9ccaf4326187d73ac79f18316c5bb5cb7e9) |
| Two-chain vault    | [`0x24349b9d3bffd5537075b0664c6ca4e549fbd906`](https://hashscan.io/testnet/contract/0x24349b9d3bffd5537075b0664c6ca4e549fbd906)                                                                             | [`0xfee7c89ed50ff9cc17e59516de626c80893a617b`](https://explorer.testnet.chain.robinhood.com/address/0xfee7c89ed50ff9cc17e59516de626c80893a617b) | none                                                                                                                            |

The restricted executor on every vault is `0x42c488e89a876405ed2138af3082587fa7d63fe5`.

What this run covers, and what it does not:

- **Covered:** the HTS-backed connector on Hedera and standard OFTs on Robinhood Chain and Sepolia, peers and enforced receive options on every pair, vaults fixed to each other, HTS association of the Hedera vaults, owner approval and executor submission on each chain, and delivery on all six routes.
- **Seeded on Robinhood Chain.** The token's supply was minted on Robinhood Chain, because that deployment ran before a Sepolia wallet was funded. The Sepolia token started at zero and was funded over the bridge.
- **No exposure ledger.** The transfers were approved and sent directly through the vaults. The PostgreSQL reservation steps (`submit`, `reconcile`) were not part of this run. [Subsequent local PostgreSQL run](#public-testnet-transfer-through-local-postgresql-6-december-2026) · [Issue #77](https://github.com/r0bops/MakerMind/issues/77)
- **A mock token.** mmbUSD is a test token issued for this run. It is not the token in the funded SaucerSwap pool.

Check the run against public receipts. The command uses the same settlement verifier as the executor and needs no keys:

```sh
MAKERMIND_RHC_RPC_URL=https://robinhood-testnet.drpc.org \
MAKERMIND_SEPOLIA_RPC_URL=https://sepolia.gateway.tenderly.co \
  npm run bridge:verify
```

The verifier reads contract state at the block of each receipt. The default public Robinhood Chain and Sepolia RPCs do not serve past state, so point both variables at RPCs that do. A receipt only verifies once its block is finalized, which took about 25 minutes on Robinhood Chain and about 15 on Sepolia.

The recorded plans, hashes and addresses are in [`fixtures/layerzero-bridge-run.json`](../packages/decision/fixtures/layerzero-bridge-run.json).

## Public testnet transfer through local PostgreSQL, 6 December 2026

The Robinhood vault owner approved nonce 6 for exactly 1 mmbUSD to the Hedera vault. The restricted executor signed locally with an encrypted keystore. The submitter wrote the signed transaction to the local PostgreSQL ledger before broadcasting it. The two public receipts share LayerZero GUID `0x2bd61a43bee3c71e4d550090f5432533d2ee29287311558b4036cf8506ab0b8d`. [Owner approval](https://explorer.testnet.chain.robinhood.com/tx/0x4efa925c92246a0502aeb34f7bb0fd67abbdc029ce19d048ae2ed25bec29c2b3) · [LayerZero message](https://scan-testnet.layerzero-api.com/v1/messages/tx/0x2e568e98b0bfbed2d32e18a6be1cab49b81425203784c610baa1dcd1a9740a82)

| Observation | Local bridge exposure (mock USD) | Evidence |
| --- | ---: | --- |
| Before executor signing | 1.000000 reserved | The owner cap was 276.972969, including 275.972969 for the existing Robinhood LP. The bridge reservation used the remaining 1.000000. |
| Source transaction succeeded, 06:43:54 UTC | 1.000000 held | The executor sent 1 mmbUSD from the Robinhood vault in block 161633559. [Source receipt](https://explorer.testnet.chain.robinhood.com/tx/0x2e568e98b0bfbed2d32e18a6be1cab49b81425203784c610baa1dcd1a9740a82) |
| Destination credit, 06:44:51 UTC | 1.000000 held pending source finality | The Hedera OFT credited 1,000,000 base units to vault `0x1375ecae7f9c790abebd8021364cd3d01eca2dbd` in block 43994278, 57 seconds after the source block. [Destination receipt](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0x32bd3f892ce06ed9cce46da930e0e033c019a70103a61413c4621f055018f300) |
| Finalized receipt reconciliation, 07:10:54 UTC | 0.000000 held | PostgreSQL recorded `IN_TRANSIT` and `DELIVERED`, closed the reservation and restored 1.000000 mock USD of available capacity. The Robinhood finalized head reached 161636444, past the send block 161633559. Total exposure returned to 275.972969 mock USD. |

The local run used the shared submit and reconcile functions with a user-unlocked executor keystore. Deployment-ledger verification and the ongoing executor custody decision remain tracked in [issue #77](https://github.com/r0bops/MakerMind/issues/77).

## Owner controls

The bridge vault holds one asset. Its constructor fixes each recipient vault and OFT peer by EID. The owner approves the destination chain, token amount, minimum received, native fee cap, deadline and relay options for a single nonce. The executor can use that approval once. The vault checks that the OFT peer still matches, derives the recipient from its fixed route, pays the quoted fee, and clears any token allowance after sending. The owner retains recovery and executor revocation. Hedera receiving vaults associate with the HTS asset before inbound delivery. [Bridge vault](../packages/foundry/contracts/BridgeTransferVault.sol)

The exposure budget reserves the transfer's upper-bound USD value before signing. A successful source receipt reports **in transit** and keeps that amount reserved. The verifier matches the source calldata, vault event and OFT GUID with the finalized destination event for the named vault. It checks base-unit conversion across both OFTs and records elapsed block time. Only a verified destination delivery or a finalized source revert releases the bridge reservation. [Settlement verifier](../packages/decision/layerzero-bridge.mjs) · [PostgreSQL integration test](../packages/decision/test/bridge-exposure.integration.mjs)

The Hedera contract fee cap uses tinybars. A sender using the JSON-RPC Relay multiplies the native fee value by 10¹⁰ to transmit it in weibars. The receipt verifier applies the same conversion. [Hedera developer guidance](https://github.com/hashgraph/hedera-docs/blob/main/skill.md)

## Hedera token choice and delivery status

SaucerSwap V2's pool constructor associates both assets through HTS and requires that association to succeed. The Hedera side uses the HTS-backed OFT connector with six local decimals to keep the mock supply within HTS's signed 64-bit base units. A public test using this exact connector asset in the pool is still pending. [SaucerSwap pool source](https://github.com/saucerswaplabs/saucerswaplabs-v2-core/blob/master/contracts/UniswapV3Pool.sol#L104-L115) · [HTS association helper](https://github.com/saucerswaplabs/saucerswaplabs-v2-core/blob/master/contracts/libraries/AssociateHelper.sol) · [Scaffold HBAR connector](https://github.com/hedera-dev/scaffold-hbar/blob/9bda040d6ba377766696e3c96c7b98e893dfacee/packages/foundry/contracts/layerzero/hts/HTSConnector.sol) · [Hedera supply limit](https://github.com/hashgraph/hedera-protobufs/blob/main/services/basic_types.proto)

The configured default relayer is the first route to exercise. The scaffold also provides a team-operated relay for an isolated test setup, and Axelar lists a separate Robinhood testnet configuration. The public deployments on all three testnets, vault peer setup and measured transfers on every route are recorded under [Public round trip](#public-round-trip-6-december-2026). [Scaffold relay](https://github.com/hedera-dev/scaffold-hbar/blob/9bda040d6ba377766696e3c96c7b98e893dfacee/packages/nextjs/app/api/bridge/layerzero/relay/route.ts) · [Axelar deployment reference](https://docs.axelar.dev/infrastructure/network/chains-and-contracts)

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

`reconcile` needs only the source hash. It records the finalized send, then queries LayerZero Scan testnet for a delivery matching the source hash, GUID and direction. While Scan is indexing, the command returns `in-transit` with `scanStatus`. Once a destination hash is available, the verifier checks both finalized receipts before releasing the reservation. Repeating the command after delivery reuses the destination hash in the ledger and verifies the receipts again. During a Scan outage, you can pass an independently located destination hash as the last argument.

Use `discover` to check delivery without updating the ledger. It returns the verified `destinationHash` and `elapsedSeconds` when the transfer is complete. [LayerZero Scan API example](https://github.com/LayerZero-Labs/devtools/blob/main/examples/oft-solana/tasks/solana/endpoint/burn.ts)

## Settlement RPC preflight

Run `node packages/decision/check-layerzero-testnets.mjs --settlement` before funding a round trip. It checks the chain ID and finalized header, then reads the endpoint EID at a numbered block ten blocks before the finalized head. The output includes that block's hash and timestamp for each chain. The probe exits nonzero if any RPC cannot serve the historical state. A passing result covers the sampled blocks.

The public Robinhood testnet endpoint returned a finalized header in the 4 December 2026 check but answered one historical `eth_call` with `historical state ... is not available`. Other samples passed, including block `0x995cc9f` at `03:27:40 UTC`. The bridge CLI and Compose now default to the Robinhood testnet dRPC endpoint for historical state. If an existing installation overrides this endpoint, set `MAKERMIND_RHC_RPC_URL` to a working archive provider for both preflight and settlement verification. Keep the bridge reservation until the verifier can check the actual receipt blocks. [Robinhood archive endpoint guidance](https://docs.robinhood.com/chain/connecting/)

```sh
node packages/decision/check-layerzero-testnets.mjs
node packages/decision/check-layerzero-testnets.mjs --settlement
forge test --root packages/foundry --match-contract BridgeTransferVaultTest
MAKERMIND_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres npm run test:budget --prefix packages/decision
```
