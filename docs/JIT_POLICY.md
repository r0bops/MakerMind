# Protocol liquidity policy demo

Run the local policy API and mock consumer together.

```sh
npm ci --prefix packages/decision
node packages/decision/jit-policy-demo.mjs
```

The demo POSTs a just-in-time liquidity request to `/v1/jit-policy`. It asks for 8.5 mock base tokens at 0.994900 against the recorded 0.991100 reference. The policy uses the same after-cost comparison with holding as the desk. It signs a five-token fill with a 20-second expiry and a price between 0.992493 and 0.996055. Under the replay assumptions, the offered fill improves projected value by 0.012039 quote tokens over holding. The low bid at 0.991100 is declined because holding wins after costs.

The EIP-712 signature binds the request ID, intended consumer, market, valuation hash, size bounds, price bounds, and expiry. The mock consumer pins the issuer's address and rejects tampering, expiry, repeat consumption, or an out-of-bounds fill. The lower price bound includes the assumed cost of filling the signed size. The mock uses a temporary signing key and listens on localhost.

This is the Aqua0 interface demonstration. The policy is advisory and uses replay inputs. The demo includes no partner feedback. [Issue #28](https://github.com/r0bops/MakerMind/issues/28)

## 1inch Aqua fork verification

The same engine signs a chain- and contract-bound policy for the fork consumer. The consumer uses the deployed 1inch Aqua registry on an isolated Robinhood Chain fork. It checks the signer, caller, expiry, price and allocation, and consumes each request once. The run ships five mock base tokens to the strategy, settles them for 4.974500 mock quote tokens through an atomic Aqua pull and push, reconciles both wallets, and docks the remaining virtual balances. The fork uses mock assets, a custom Aqua app and a recorded reference price. [Aqua contracts](https://business.1inch.com/portal/documentation/aqua/reference/contract-addresses.md) · [Aqua app interface](https://business.1inch.com/portal/documentation/aqua/getting-started/build-an-aquaapp)

```sh
forge build --root packages/foundry
anvil --host 127.0.0.1 --port 18570 --fork-url https://rpc.mainnet.chain.robinhood.com
```

Run the demo from another terminal while the local Anvil fork is listening.

```sh
node packages/decision/jit-policy-aqua-fork.mjs
```
