# Owner dashboard

The Next.js dashboard reads the MakerMind vault and HCS records from Hedera testnet. It shows idle token balances, the executor and heartbeat state, exposure at the labelled historical mark, the depeg replay, and the comparison with holding. The decision trail includes proposals, risk verdicts, rejected alternatives and HashScan receipts.

```sh
npm ci --prefix packages/dashboard
npm run dev --prefix packages/dashboard
```

Open **Vault** inside the desk, or select **Review exact terms** on a pending decision. Existing vault bookmarks open the same controls inside the desk. In the personal desk, **Decisions** uses the unlocked owner wallet for its deployed vault. HashPack pairing uses WalletConnect. Set `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` in `packages/dashboard/.env.local` and allow the dashboard origin in the WalletConnect project. The browser wallet option uses the injected EIP-1193 provider. The wallet keeps all signing keys. [HashPack WalletConnect guide](https://docs.hashpack.app/dapp-developers/walletconnect)

## Owner actions

The default vault is `0.0.11721194`. A testnet vault for the same two mock assets can be selected with `MAKERMIND_DASHBOARD_VAULT_ID`. The app enables writes after a fresh read matches the connected wallet to the vault owner. A deposit credits idle custody. Pause revokes the executor while preserving the owner's withdrawal rights. After signing, the app waits for the Hedera receipt and refreshes the vault. A pending receipt stays in the browser for recovery.

The exposure presets are local previews. They stay separate from the signed terms that authorize onchain execution.

## Agent activity

The Agent activity tab receives server-sent events from `/api/events`. Each event carries a timestamp, actor, type, decision ID, data source and payload. The replay displays Analyst and Risk Officer messages, recomputed scores, the Hedera mandate-size veto and the executor's receipts. It also shows the recorded x402 spend against its 0.025 HBAR cap and the hedge exposure change. Evidence links go to the public HCS messages and transaction records. [Verified veto](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11720942/messages/2) · [Recorded x402 purchase](https://hashscan.io/testnet/transaction/0.0.9185802-1796346857-584932617)

The stream currently plays verified receipt history and replayed scores. Live producers and actual venue or bridge transfer events are pending. [Issue #35](https://github.com/r0bops/MakerMind/issues/35)

## Test evidence

A local browser test wallet harness executed a 0.125000 mmrUSD deposit through the dashboard and revoked the executor. The app displayed both confirmations. Public testnet receipts show the transfer and revocation. I then withdrew the test deposit and restored the original executor permission. The vault remained withdraw-only and returned to its starting idle balances. [Deposit](https://hashscan.io/testnet/transaction/0.0.11720073-1796348353-537343378) · [Revocation](https://hashscan.io/testnet/transaction/0.0.11720073-1796348360-185449089) · [Balance restored](https://hashscan.io/testnet/transaction/0.0.11720073-1796348368-504888230) · [Executor restored](https://hashscan.io/testnet/transaction/0.0.11720073-1796348368-051983284)

Browser tests cover the owner flow, receipt-driven refresh, read-only access for another wallet, and mobile layout. A separate test checks the serialized HashPack transaction requests. Pairing with a live HashPack session and unaided onboarding by someone outside the team are pending.

```sh
npm exec --prefix packages/dashboard -- playwright install chromium
npm run build --prefix packages/dashboard
npm test --prefix packages/dashboard
npm run test:native --prefix packages/dashboard
```

The app uses Next.js, React, WalletConnect Universal Provider, the Hiero SDK, and ethers. The dashboard reads the same public fixtures and testnet evidence as the decision verifiers. [Issue #25](https://github.com/r0bops/MakerMind/issues/25)
