// Funds a new desk owner's wallet on Hedera testnet with the test dollars they chose in onboarding.
// mUSD has a supply key held by the faucet account, so the faucet mints exactly what each wallet is granted.
import { AccountId, Client, Hbar, PrivateKey, TokenMintTransaction, TransferTransaction } from '@hiero-ledger/sdk';
import { getAddress, verifyMessage } from 'ethers';
import { CAPITAL_TOKEN, FAUCET_LIMITS, faucetClaimMessage } from './desk-capital.mjs';

export { CAPITAL_TOKEN, FAUCET_LIMITS, faucetClaimMessage };
const capital = CAPITAL_TOKEN;
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const UNIT = 10 ** capital.decimals;

function reject(message, status) { throw Object.assign(new Error(message), { status }); }

/** Returns the checksummed address and whole-token amount of a signed funding request, or throws a 4xx. */
export function authenticateFunding(body) {
  const amount = Number(body?.amount);
  if (!Number.isInteger(amount) || amount < FAUCET_LIMITS.min || amount > FAUCET_LIMITS.max) {
    reject(`Choose between ${FAUCET_LIMITS.min.toLocaleString('en-US')} and ${FAUCET_LIMITS.max.toLocaleString('en-US')} ${capital.symbol}.`, 400);
  }
  try {
    const address = getAddress(body.address);
    if (verifyMessage(faucetClaimMessage(address, amount), body.signature) === address) return { address, amount };
  } catch { /* Invalid wallet proof. */ }
  return reject('Sign the funding request with the receiving wallet.', 403);
}

/** What the wallet already holds, read from the public mirror node. A wallet that was never funded has no account yet. */
export async function fundedBalance(address, request = fetch) {
  const response = await request(`${MIRROR}/accounts/${address}/tokens?token.id=${capital.token}`, { signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  if (!response.ok) reject('Could not read the wallet from Hedera. Try again.', 503);
  const [holding] = (await response.json()).tokens ?? [];
  return holding ? holding.balance / UNIT : 0;
}

const explorer = (id) => `https://hashscan.io/testnet/transaction/${id}`;
const inFlight = new Map();

/** Mints the requested test dollars and sends them, with a little HBAR for fees, to a wallet that holds none yet. */
export async function fundDesk(body, { env = process.env, request = fetch } = {}) {
  const { address, amount } = authenticateFunding(body);
  if (!/^0\.0\.\d+$/.test(env.MAKERMIND_FAUCET_ID ?? '') || !env.MAKERMIND_FAUCET_KEY) reject('The desk faucet is offline.', 503);
  if (inFlight.has(address)) return inFlight.get(address);
  const work = (async () => {
    const held = await fundedBalance(address, request);
    if (held) return { address, token: capital.token, symbol: capital.symbol, amount: held, already: true };
    const client = Client.forTestnet().setOperator(env.MAKERMIND_FAUCET_ID, PrivateKey.fromStringECDSA(env.MAKERMIND_FAUCET_KEY.replace(/^0x/, '')))
      .setMaxAttempts(3).setRequestTimeout(30_000);
    try {
      const units = amount * UNIT;
      const mint = await new TokenMintTransaction().setTokenId(capital.token).setAmount(units).setMaxTransactionFee(new Hbar(5)).execute(client);
      await mint.getReceipt(client);
      // The first transfer to a new address creates its account; token slots are associated automatically.
      const destination = AccountId.fromEvmAddress(0, 0, address);
      const transfer = await new TransferTransaction().setMaxTransactionFee(new Hbar(5))
        .addHbarTransfer(env.MAKERMIND_FAUCET_ID, new Hbar(-FAUCET_LIMITS.hbar)).addHbarTransfer(destination, new Hbar(FAUCET_LIMITS.hbar))
        .addTokenTransfer(capital.token, env.MAKERMIND_FAUCET_ID, -units).addTokenTransfer(capital.token, destination, units).execute(client);
      await transfer.getReceipt(client);
      return { address, token: capital.token, symbol: capital.symbol, amount, hbar: FAUCET_LIMITS.hbar,
        mint: explorer(mint.transactionId.toString()), transfer: explorer(transfer.transactionId.toString()) };
    } finally { client.close(); }
  })();
  inFlight.set(address, work);
  try { return await work; } finally { inFlight.delete(address); }
}
