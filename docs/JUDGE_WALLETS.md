# Judge funding wallets

Select **Open your desk → Create a new wallet**, enter your invitation, or follow the private wallet link. Choose a password and select **Create and fund my testnet wallet**. The browser creates an ECDSA owner key and saves its encrypted ethers keystore before requesting funding. Each invitation reserves one transfer of 25 test HBAR, 5 mmrUSDC and 5 mmrUSD. The workspace opens when Hedera Mirror Node indexes the successful transfer. Follow the starter receipt to verify the grant. [Hedera account creation from an EVM alias](https://docs.hedera.com/learn/core-concepts/accounts/auto-account-creation)

## Enable grants

1. Prepare a dedicated Hedera testnet ECDSA sponsor account. Stock it with 25 HBAR and 5 units of each mock token per invitation, plus transfer and automatic association fees. The mock tokens are `0.0.11721057` and `0.0.11721058`. Keep the sponsor, LP owner, executor and trader keys separate.
2. Run `node packages/decision/create-judge-invite.mjs` once per judge in a private terminal. Append the printed digest to the comma-separated `MAKERMIND_JUDGE_INVITE_HASHES` setting. Give that judge the private path on the dashboard's HTTPS origin. The URL fragment stays in the browser until redemption sends the invitation in a POST.
3. Configure `MAKERMIND_JUDGE_SPONSOR_ID` and `MAKERMIND_JUDGE_SPONSOR_KEY` in the dashboard environment. Use the sponsor's numeric account ID and raw ECDSA key. Docker Compose wires the private PostgreSQL URL and initializes the claims table. For a standalone dashboard, set `MAKERMIND_JUDGE_DATABASE_URL` and run `packages/decision/prepare-local-ledger.mjs` against the same database with `MAKERMIND_LOCAL_DATABASE_URL`.
4. Start the configured release. Verify one invitation's HashScan transfer and displayed wallet balances before issuing more invitations. Budget the grant size against testnet fees before the judging session.

Returning judges can reopen the link and unlock their wallet. Download the encrypted backup again after deploying the vault so the backup includes its deployment receipt. To move devices, use the original invitation, password and **Restore an encrypted wallet backup**. Losing both the local keystore and backup loses access to the wallet.

A pending claim reuses the signed transfer reserved in PostgreSQL. If Hedera reports a failed or expired transfer, check its receipt and sponsor inventory before issuing a replacement invitation. Preserve the claims database across restarts.

## What the judge can run

- **Personal testnet vault.** Create the vault, deposit fee HBAR, associate the pool assets, authorize the restricted executor and arm the heartbeat. Approve both exact token allowances and the proposed mint. The restricted executor signs the final mint in its external wallet, and the vault holds the resulting LP NFT. The judge can revoke the executor and withdraw inventory, HBAR or a position by serial. Owner transactions link to HashScan.
- **Personal simulations.** Quiet market, price whipsaw and venue flow run with virtual capital. Each address has its own saved steps and owner approval decisions in the current browser.
- **Shared evidence.** USDC depeg and HIMS are recorded replays. Buy pressure uses the demonstration trader. The four worker journals show activity on the shared demonstration desk.

The deployment bytecode comes from the repository's `MandateVault.sol` under its pinned Foundry compiler and settings. To verify it locally:

```sh
forge build --root packages/foundry
node --input-type=module -e "import fs from 'node:fs'; import assert from 'node:assert/strict'; assert.equal(JSON.parse(fs.readFileSync('packages/foundry/out/MandateVault.sol/MandateVault.json')).bytecode.object, fs.readFileSync('packages/dashboard/public/contracts/mandate-vault.hex','utf8').trim())"
```
