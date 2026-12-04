# Treasury approval and recovery

## Current test vault

The Hedera testnet fixture uses one owner address and one executor address. The owner assigns or revokes the executor, approves each mint's exact token amounts, tick bounds, slippage minima, HBAR fee cap and deadline, and can withdraw the position and HBAR without executor cooperation. The heartbeat blocks new risk after the executor stops checking in; it does not block owner withdrawals. See [the testnet fixture](TESTNET_FIXTURE.md) and [MandateVault](../packages/foundry/contracts/MandateVault.sol).

These controls protect against a stalled or compromised executor while the owner key is available. They do not provide key recovery: if the sole owner key is lost or unavailable, the contract has no alternate signer, guardian, timelock bypass or upgrade path. The current deployment is a test fixture, not a production treasury mandate.

## Two-of-three recovery rehearsal

An isolated Hedera testnet account held 3 HBAR behind a native two-of-three ECDSA key policy. One treasury signer created a scheduled recovery transfer for 0.1 HBAR. The schedule stayed pending and the balance stayed at 3 HBAR. A different treasury signer then approved the same schedule with the remaining signer absent. Hedera executed the recovery and the treasury balance moved to 2.9 HBAR. The testnet funder covered transaction fees. [Schedule](https://hashscan.io/testnet/schedule/0.0.11721822) · [Executed transfer](https://hashscan.io/testnet/transaction/1796349352.433532105)

```sh
npm ci --prefix packages/decision
node packages/decision/testnet-treasury-proof.mjs verify packages/decision/fixtures/hedera-treasury-recovery-run.json
```

Under the team's proposed policy, two treasury signers would approve exact risk actions, revoke delegation and approve owner withdrawals. A guardian could pause or lower a limit without permission to move funds, unpause or raise limits. The executor would submit only actions authorized by the mandate. The remaining two signers could withdraw if one signer were unavailable. If two signers were unavailable, the guardian or heartbeat could stop new risk while the team restores quorum or invokes a separately approved recovery procedure. The rehearsal covers a native account transfer. The deployed vault still has one owner and would need its own threshold ownership integration and rehearsal. [Team policy draft](https://github.com/r0bops/MakerMind/blob/design/docs/DECISIONS.md#4-who-can-approve-and-recover-capital-for-a-treasury-18)

## Production policy decision

Before a production treasury delegates capital, its authorized signers should record and approve:

1. **Approval authority:** which person or signer set can assign the executor, approve a risk action, pause new actions and revoke delegation.
2. **Recovery authority:** which signer set can withdraw positions and assets when the primary approver is unavailable, and how that authority is protected from unilateral executor use.
3. **Risk limits:** per-action token and HBAR caps, aggregate exposure limits, slippage bounds, and the conditions requiring a second approval.
4. **Unavailable signer procedure:** the delay or quorum needed to replace an unavailable signer, plus how the treasury continues to allow owner exits while blocking new risk.

The team has not approved a production signer quorum, recovery delay or aggregate exposure cap in this repository. Do not present the single-owner test fixture as satisfying those governance requirements. Record the approved policy here before describing a production treasury flow.
