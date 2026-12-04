# Bridge custody and testnet routes

The LayerZero V2 endpoint check reads chain IDs, EIDs, endpoint bytecode, send and receive libraries, DVNs, and the configured executor on each testnet. On 4 December 2026 all six directed paths were configured. Each default used one required DVN, identified in LayerZero's registry as LayerZero Labs. The Hedera–Robinhood defaults specified one confirmation in each direction. The two paths originating from Sepolia specified two source confirmations. These are deployment and configuration checks. Delivery depends on the token peers, relayer and funded send. [LayerZero deployment registry](https://metadata.layerzero-api.com/v1/metadata/deployments)

| Network | EVM chain ID | LayerZero EID | Endpoint |
| --- | ---: | ---: | --- |
| Hedera testnet | 296 | 40285 | `0xbd672d1562dd32c23b563c989d8140122483631d` |
| Robinhood Chain testnet | 46630 | 40451 | `0x3acaaf60502791d199a5a5f0b173d78229ebfe32` |
| Sepolia | 11155111 | 40161 | `0x6edce65403992e310a62460808c4b910d972f10f` |

## Owner controls

The bridge vault holds one asset. Its constructor fixes each recipient vault and OFT peer by EID. The owner approves the destination chain, token amount, minimum received, native fee cap, deadline and relay options for a single nonce. The executor can use that approval once. The vault checks that the OFT peer still matches, derives the recipient from its fixed route, pays the quoted fee, and clears any token allowance after sending. The owner retains recovery and executor revocation. Hedera receiving vaults associate with the HTS asset before inbound delivery. [Bridge vault](../packages/foundry/contracts/BridgeTransferVault.sol)

The exposure budget reserves the transfer's upper-bound USD value before signing. A successful source receipt reports **in transit** and keeps that amount reserved. The verifier matches the source calldata, vault event and OFT GUID with the finalized destination event for the named vault. It checks base-unit conversion across both OFTs and records elapsed block time. Only a verified destination delivery or a finalized source revert releases the bridge reservation. [Settlement verifier](../packages/decision/layerzero-bridge.mjs) · [PostgreSQL integration test](../packages/decision/test/bridge-exposure.integration.mjs)

The Hedera contract fee cap uses tinybars. A sender using the JSON-RPC Relay multiplies the native fee value by 10¹⁰ to transmit it in weibars. The receipt verifier applies the same conversion. [Hedera developer guidance](https://github.com/hashgraph/hedera-docs/blob/main/skill.md)

## Hedera token choice and delivery status

SaucerSwap V2's pool constructor associates both assets through HTS and requires that association to succeed. The Hedera side of this route therefore needs the HTS-backed OFT connector. The vendor's bridge template configures 18 local token decimals. For a larger mock supply, configure six Hedera token decimals before deployment while keeping compatible shared decimals across peers. HTS counts supply in signed 64-bit base units. The selected connector and token must still be deployed and exercised with the pool. [SaucerSwap pool source](https://github.com/saucerswaplabs/saucerswaplabs-v2-core/blob/master/contracts/UniswapV3Pool.sol#L104-L115) · [HTS association helper](https://github.com/saucerswaplabs/saucerswaplabs-v2-core/blob/master/contracts/libraries/AssociateHelper.sol) · [Scaffold HBAR connector](https://github.com/hedera-dev/scaffold-hbar/blob/9bda040d6ba377766696e3c96c7b98e893dfacee/packages/foundry/contracts/layerzero/hts/HTSConnector.sol) · [Hedera supply limit](https://github.com/hashgraph/hedera-protobufs/blob/main/services/basic_types.proto)

The configured default relayer is the first route to exercise. The scaffold also provides a team-operated relay for an isolated test setup, and Axelar lists a separate Robinhood testnet configuration. MakerMind's three OFT deployments, vault peer setup, live Hedera → Robinhood → Hedera transfer, and measured delivery times are pending funded testnet wallets. [Scaffold relay](https://github.com/hedera-dev/scaffold-hbar/blob/9bda040d6ba377766696e3c96c7b98e893dfacee/packages/nextjs/app/api/bridge/layerzero/relay/route.ts) · [Axelar deployment reference](https://docs.axelar.dev/infrastructure/network/chains-and-contracts)

## Settlement RPC preflight

Run `node packages/decision/check-layerzero-testnets.mjs --settlement` before funding a round trip. It checks the chain ID and finalized header, then reads the endpoint EID at a numbered block ten blocks before the finalized head. The output includes that block's hash and timestamp for each chain. The probe exits nonzero if any RPC cannot serve the historical state. A passing result covers the sampled blocks.

The public Robinhood testnet endpoint returned a finalized header in the 4 December 2026 check but answered one historical `eth_call` with `historical state ... is not available`. Other samples passed, including block `0x995cc9f` at `03:27:40 UTC`. If historical state is unavailable, use a Robinhood testnet archive RPC. Set `MAKERMIND_RHC_RPC_URL` for the preflight and supply the same RPC to the settlement verifier. Keep the bridge reservation until the verifier can check the actual receipt blocks. [Robinhood archive endpoint guidance](https://docs.robinhood.com/chain/connecting/)

```sh
node packages/decision/check-layerzero-testnets.mjs
node packages/decision/check-layerzero-testnets.mjs --settlement
forge test --root packages/foundry --match-contract BridgeTransferVaultTest
MAKERMIND_TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres npm run test:budget --prefix packages/decision
```
