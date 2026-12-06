# Verify the liquidity desk

Open **Live decision** from the wallet-free walkthrough to see the latest Robinhood Chain testnet position read, price reference, observation time and risk verdict. A HOLD keeps the position in place. The USDC depeg and HIMS tabs replay historical prices with simulated fills. The five records below are from Hedera testnet.

| What to check | What the record proves |
| --- | --- |
| [Analyst proposal for #493](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/3) | The Analyst proposed removing 60% of the position after a replayed weekend shock. |
| [Risk Officer approval](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/4) | A second account approved the same action digest and named proposal sequence 3. |
| [Recorded #493 settlement](https://hashscan.io/testnet/transaction/0xe0ffd9ca43a1d206e2ca481649f8081e6232a7f4aed9b018c0df595ef58eaed0) | The restricted executor removed 101,512,499 liquidity units after exact owner approval, leaving 67,675,000 in the position. |
| [Recorded #530 escalation](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720113/messages/15) | The later decision escalated on a mapped price benchmark and has no reduction receipt. The Executor published this audit record. |
| [Owner recovery](https://hashscan.io/testnet/transaction/0xe1025a63fb6db73e6c3773b7f753b2c51fa155e61dbf00ff581b78e6a3d35801) | After the scheduled heartbeat expired, the owner recovered both collected tokens from the #493 vault. |

## Who can move the funds?

The demo trusts one owner account, `0.0.11720073`. The owner can approve exact terms, revoke the executor and withdraw inventory or the NFT. The executor checks the vault, position, amount, minimum proceeds, nonce and deadline. A compatible standing mandate also limits size, frequency and expiry. The deployed #530 vault requires an explicit approval. When the HIP-1215 heartbeat expires, the vault enters withdraw-only mode and the owner retains recovery rights.
