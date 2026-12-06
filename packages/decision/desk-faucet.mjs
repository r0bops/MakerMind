// Funds a new desk owner's wallet on Hedera testnet with the test dollars they chose in onboarding.
// mUSD has a supply key held by the faucet account, so the faucet mints exactly what each wallet is granted.
import { AccountId, Client, Hbar, PrivateKey, TokenMintTransaction, TransferTransaction } from '@hiero-ledger/sdk';
import { Contract, JsonRpcProvider, Wallet, getAddress, parseEther, verifyMessage } from 'ethers';
import { Interface } from 'ethers';
import { CAPITAL_TOKEN, FAUCET_LIMITS, faucetClaimMessage, poolPrice, sepoliaPoolPrice } from './desk-capital.mjs';
import { fundRobinhood } from './desk-robinhood.mjs';

export { CAPITAL_TOKEN, FAUCET_LIMITS, faucetClaimMessage };
const capital = CAPITAL_TOKEN;
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const UNIT = 10 ** capital.decimals;
const RPC = 'https://testnet.hashio.io/api';
const pool = new Interface(['function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)']);

function reject(message, status) { throw Object.assign(new Error(message), { status }); }

/** Returns the checksummed address and whole-token amount of a signed funding request, or throws a 4xx. */
export function authenticateFunding(body) {
  const amount = Number(body?.amount);
  if (!Number.isInteger(amount) || amount < FAUCET_LIMITS.min || amount > FAUCET_LIMITS.max) {
    reject(`Choose between ${FAUCET_LIMITS.min.toLocaleString('en-US')} and ${FAUCET_LIMITS.max.toLocaleString('en-US')} ${capital.symbol}.`, 400);
  }
  const assetValue = Number(body?.assetValue ?? 0);
  const sepoliaValue = Number(body?.sepoliaValue ?? 0);
  const robinhoodValue = Number(body?.robinhoodValue ?? 0);
  if (!Number.isInteger(sepoliaValue) || sepoliaValue < 0 || sepoliaValue > amount / 2) reject('The part delivered on Sepolia must be at most half of the capital.', 400);
  if (!Number.isInteger(robinhoodValue) || robinhoodValue < 0 || robinhoodValue > amount / 2) reject('The part delivered on Robinhood Chain must be at most half of the capital.', 400);
  const elsewhere = sepoliaValue + robinhoodValue;
  if (elsewhere > amount) reject('The parts delivered on other chains add up to more than the capital.', 400);
  if (!Number.isInteger(assetValue) || assetValue < 0 || assetValue > (amount - elsewhere) / 2) reject('The part delivered as the asset must be at most half of the Hedera capital.', 400);
  try {
    const address = getAddress(body.address);
    if (verifyMessage(faucetClaimMessage(address, amount, assetValue, sepoliaValue, robinhoodValue), body.signature) === address) return { address, amount, assetValue, sepoliaValue, robinhoodValue };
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

/** The pool's current price in mUSD per asset token. */
export async function readPoolPrice(request = fetch) {
  const response = await request(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(12_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: capital.pool.address, data: pool.encodeFunctionData('slot0') }, 'latest'] }) });
  const result = await response.json();
  if (!response.ok || result.error) reject('Could not read the pool price from Hedera. Try again.', 503);
  return poolPrice(pool.decodeFunctionResult('slot0', result.result)[0]);
}

// One Sepolia grant at a time, so the faucet's transactions keep their order.
let sepoliaQueue = Promise.resolve();
const erc20 = ['function mint(address,uint256)', 'function balanceOf(address) view returns (uint256)'];

/** Mints the Sepolia share of the capital, half as the asset at the pool's price, and sends a little ETH for fees. */
export function fundSepolia(address, value, env = process.env) {
  const { sepolia } = capital;
  const work = sepoliaQueue.then(async () => {
    const provider = new JsonRpcProvider(env.MAKERMIND_SEPOLIA_RPC_URL || sepolia.rpc, sepolia.chainId, { staticNetwork: true });
    try {
      const faucet = new Wallet(`0x${env.MAKERMIND_FAUCET_KEY.replace(/^0x/, '')}`, provider);
      const usd = new Contract(sepolia.usd, erc20, faucet);
      const asset = new Contract(sepolia.asset, erc20, faucet);
      const held = await usd.balanceOf(address);
      if (held > 0n) return { network: sepolia.network, already: true, dollars: Number(held) / UNIT };
      const [sqrt] = await new Contract(sepolia.pool, ['function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)'], provider).slot0();
      const price = sepoliaPoolPrice(sqrt);
      const dollars = Math.floor(value / 2);
      const assetUnits = BigInt(Math.floor(dollars / price * UNIT));
      const nonce = await faucet.getNonce('pending');
      const sent = await Promise.all([usd.mint(address, BigInt(dollars) * BigInt(UNIT), { nonce }), asset.mint(address, assetUnits, { nonce: nonce + 1 }),
        faucet.sendTransaction({ to: address, value: parseEther(sepolia.eth), nonce: nonce + 2 })]);
      const receipts = await Promise.all(sent.map((tx) => tx.wait(1, 120_000)));
      if (receipts.some((receipt) => receipt?.status !== 1)) reject('Sepolia funding did not confirm. Try again.', 503);
      return { network: sepolia.network, value, dollars, asset: { symbol: capital.asset.symbol, amount: Number(assetUnits) / UNIT, price },
        transaction: `https://sepolia.etherscan.io/tx/${sent[0].hash}` };
    } finally { provider.destroy(); }
  });
  sepoliaQueue = work.catch(() => {});
  return work;
}

const explorer = (id) => `https://hashscan.io/testnet/transaction/${id}`;
const inFlight = new Map();

/** Mints the requested test dollars and sends them, with a little HBAR for fees, to a wallet that holds none yet. */
export async function fundDesk(body, { env = process.env, request = fetch } = {}) {
  const { address, amount, assetValue, sepoliaValue, robinhoodValue } = authenticateFunding(body);
  if (!/^0\.0\.\d+$/.test(env.MAKERMIND_FAUCET_ID ?? '') || !env.MAKERMIND_FAUCET_KEY) reject('The desk faucet is offline.', 503);
  if (inFlight.has(address)) return inFlight.get(address);
  const work = (async () => {
    // The Sepolia share is its own grant, so a retry after a partial failure completes only what is missing.
    const sepolia = sepoliaValue ? await fundSepolia(address, sepoliaValue, env).catch((error) => ({ network: capital.sepolia.network, error: error.message || 'Sepolia funding failed.' })) : null;
    const robinhood = robinhoodValue ? await fundRobinhood(address, robinhoodValue, env).catch((error) => ({ network: capital.robinhood.network, error: error.message || 'Robinhood Chain funding failed.' })) : null;
    const held = await fundedBalance(address, request);
    if (held) return { address, token: capital.token, symbol: capital.symbol, amount: held, already: true, sepolia, robinhood };
    const client = Client.forTestnet().setOperator(env.MAKERMIND_FAUCET_ID, PrivateKey.fromStringECDSA(env.MAKERMIND_FAUCET_KEY.replace(/^0x/, '')))
      .setMaxAttempts(3).setRequestTimeout(30_000);
    try {
      // Part of the capital arrives as the asset, valued at the pool's own price, so nothing has to be swapped first.
      const price = assetValue ? await readPoolPrice(request) : null;
      const assetUnits = assetValue ? Math.floor(assetValue / price * 10 ** capital.asset.decimals) : 0;
      const units = (amount - sepoliaValue - robinhoodValue - assetValue) * UNIT;
      const mint = await new TokenMintTransaction().setTokenId(capital.token).setAmount(units).setMaxTransactionFee(new Hbar(5)).execute(client);
      await mint.getReceipt(client);
      if (assetUnits) await (await new TokenMintTransaction().setTokenId(capital.asset.token).setAmount(assetUnits).setMaxTransactionFee(new Hbar(5)).execute(client)).getReceipt(client);
      // The first transfer to a new address creates its account; token slots are associated automatically.
      const destination = AccountId.fromEvmAddress(0, 0, address);
      const send = new TransferTransaction().setMaxTransactionFee(new Hbar(5))
        .addHbarTransfer(env.MAKERMIND_FAUCET_ID, new Hbar(-FAUCET_LIMITS.hbar)).addHbarTransfer(destination, new Hbar(FAUCET_LIMITS.hbar))
        .addTokenTransfer(capital.token, env.MAKERMIND_FAUCET_ID, -units).addTokenTransfer(capital.token, destination, units);
      if (assetUnits) send.addTokenTransfer(capital.asset.token, env.MAKERMIND_FAUCET_ID, -assetUnits).addTokenTransfer(capital.asset.token, destination, assetUnits);
      const transfer = await send.execute(client);
      await transfer.getReceipt(client);
      return { address, token: capital.token, symbol: capital.symbol, amount, hbar: FAUCET_LIMITS.hbar,
        dollars: units / UNIT, asset: assetUnits ? { symbol: capital.asset.symbol, amount: assetUnits / 10 ** capital.asset.decimals, value: assetValue, price } : null,
        sepolia, robinhood, mint: explorer(mint.transactionId.toString()), transfer: explorer(transfer.transactionId.toString()) };
    } finally { client.close(); }
  })();
  inFlight.set(address, work);
  try { return await work; } finally { inFlight.delete(address); }
}
