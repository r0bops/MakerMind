# Protocol liquidity policy demo

Run the local policy API and mock consumer together.

```sh
npm ci --prefix packages/decision
node packages/decision/jit-policy-demo.mjs
```

The demo POSTs a just-in-time liquidity request to `/v1/jit-policy`. It asks for 8.5 mock base tokens at 0.994900 against the recorded 0.991100 reference. The policy uses the same after-cost comparison with holding as the desk. It signs a five-token fill with a 20-second expiry and a price between 0.992493 and 0.996055. Under the replay assumptions, the offered fill improves projected value by 0.012039 quote tokens over holding. The low bid at 0.991100 is declined because holding wins after costs.

The EIP-712 signature binds the request ID, intended consumer, market, valuation hash, size bounds, price bounds, and expiry. The mock consumer pins the issuer's address and rejects tampering, expiry, repeat consumption, or an out-of-bounds fill. The lower price bound includes the assumed cost of filling the signed size. The mock uses a temporary signing key and listens on localhost.

This is the Aqua0 interface demonstration. The policy is advisory and uses replay inputs. The demo creates no exercisable order, moves no tokens, and includes no partner feedback. Running the 1inch Aqua strategy on a fork is deferred. [Issue #28](https://github.com/r0bops/MakerMind/issues/28)
