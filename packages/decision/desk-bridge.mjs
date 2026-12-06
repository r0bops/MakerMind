// The MakerMind test relayer between Hedera testnet and Ethereum Sepolia for the desk's two test tokens.
// A wallet sends tokens to the relayer on one chain; after checking those transfers on chain, the relayer
// issues the same amounts to the same wallet on the other chain. Test tokens only: the relayer is the faucet.
import { AccountId, Client, Hbar, PrivateKey, TokenMintTransaction, TransferTransaction } from '@hiero-ledger/sdk';
import { Contract, Interface, JsonRpcProvider, Wallet, getAddress } from 'ethers';
import { CAPITAL_TOKEN, hederaAddress } from './desk-capital.mjs';

const { sepolia } = CAPITAL_TOKEN;
const transfer = new Interface(['event Transfer(address indexed from,address indexed to,uint256 value)']);
const CHAINS = {
  uniswap: { rpc: (env) => env.MAKERMIND_SEPOLIA_RPC_URL || sepolia.rpc, chainId: sepolia.chainId, usd: sepolia.usd, asset: sepolia.asset, relay: sepolia.faucet },
  saucerswap: { rpc: () => 'https://testnet.hashio.io/api', chainId: 296, usd: hederaAddress(CAPITAL_TOKEN.token), asset: hederaAddress(CAPITAL_TOKEN.asset.token), relay: hederaAddress(CAPITAL_TOKEN.faucet) },
};
const LIMIT = 2_000_000n * 10n ** 6n;
const done = new Set();   // source transactions already honoured by this server
let queue = Promise.resolve();
function reject(message, status) { throw Object.assign(new Error(message), { status }); }

/** What the wallet sent to the relayer in those transactions, read from finalized-enough receipts on the source chain. */
export async function readDeposits(from, address, hashes, env = process.env) {
  const chain = CHAINS[from];
  const provider = new JsonRpcProvider(chain.rpc(env), chain.chainId, { staticNetwork: true });
  try {
    const totals = { usd: 0n, asset: 0n };
    for (const hash of hashes) {
      let receipt = null;
      for (let attempt = 0; attempt < 8 && !receipt; attempt += 1) { receipt = await provider.getTransactionReceipt(hash); if (!receipt) await new Promise((resolve) => setTimeout(resolve, 1500)); }
      if (!receipt || receipt.status !== 1) reject('A transfer to the relayer has not confirmed yet. Try again.', 409);
      for (const log of receipt.logs) {
        const side = log.address.toLowerCase() === chain.usd.toLowerCase() ? 'usd' : log.address.toLowerCase() === chain.asset.toLowerCase() ? 'asset' : null;
        if (!side || log.topics[0] !== transfer.getEvent('Transfer').topicHash) continue;
        const { args } = transfer.parseLog(log);
        if (args.from.toLowerCase() === address.toLowerCase() && args.to.toLowerCase() === chain.relay.toLowerCase()) totals[side] += args.value;
      }
    }
    return totals;
  } finally { provider.destroy(); }
}

async function issueOnHedera(address, { usd, asset }, env) {
  const client = Client.forTestnet().setOperator(env.MAKERMIND_FAUCET_ID, PrivateKey.fromStringECDSA(env.MAKERMIND_FAUCET_KEY.replace(/^0x/, ''))).setMaxAttempts(3).setRequestTimeout(30_000);
  try {
    const send = new TransferTransaction().setMaxTransactionFee(new Hbar(5));
    const destination = AccountId.fromEvmAddress(0, 0, address);
    for (const [token, amount] of [[CAPITAL_TOKEN.token, usd], [CAPITAL_TOKEN.asset.token, asset]]) {
      if (amount <= 0n) continue;
      await (await new TokenMintTransaction().setTokenId(token).setAmount(amount.toString()).setMaxTransactionFee(new Hbar(5)).execute(client)).getReceipt(client);
      send.addTokenTransfer(token, env.MAKERMIND_FAUCET_ID, (-amount).toString()).addTokenTransfer(token, destination, amount.toString());
    }
    const sent = await send.execute(client);
    await sent.getReceipt(client);
    return `https://hashscan.io/testnet/transaction/${sent.transactionId.toString()}`;
  } finally { client.close(); }
}

async function issueOnSepolia(address, { usd, asset }, env) {
  const provider = new JsonRpcProvider(CHAINS.uniswap.rpc(env), sepolia.chainId, { staticNetwork: true });
  try {
    const relayer = new Wallet(`0x${env.MAKERMIND_FAUCET_KEY.replace(/^0x/, '')}`, provider);
    const mint = ['function mint(address,uint256)'];
    let nonce = await relayer.getNonce('pending');
    const sent = [];
    for (const [token, amount] of [[sepolia.usd, usd], [sepolia.asset, asset]]) if (amount > 0n) sent.push(await new Contract(token, mint, relayer).mint(address, amount, { nonce: nonce++ }));
    const receipts = await Promise.all(sent.map((tx) => tx.wait(1, 120_000)));
    if (receipts.some((receipt) => receipt?.status !== 1)) reject('The Sepolia delivery did not confirm. Try again.', 503);
    return `https://sepolia.etherscan.io/tx/${sent.at(-1).hash}`;
  } finally { provider.destroy(); }
}

/** Honours a set of transfers to the relayer once, delivering the same amounts on the other chain. */
export function relay(body, env = process.env) {
  const from = body?.from;
  if (!CHAINS[from]) reject('Name the venue the tokens are leaving.', 400);
  let address;
  try { address = getAddress(body.address); } catch { reject('Name the wallet.', 400); }
  const hashes = [...new Set(Array.isArray(body.hashes) ? body.hashes : [])].filter((hash) => /^0x[0-9a-fA-F]{64}$/.test(hash)).map((hash) => hash.toLowerCase());
  if (!hashes.length || hashes.length > 4) reject('Send the one or two transfers to the relayer.', 400);
  if (!/^0\.0\.\d+$/.test(env.MAKERMIND_FAUCET_ID ?? '') || !env.MAKERMIND_FAUCET_KEY) reject('The relayer is offline.', 503);
  const work = queue.then(async () => {
    if (hashes.some((hash) => done.has(hash))) reject('Those transfers were already delivered.', 409);
    const amounts = await readDeposits(from, address, hashes, env);
    if (amounts.usd + amounts.asset <= 0n) reject('Those transactions sent nothing to the relayer from this wallet.', 400);
    if (amounts.usd > LIMIT || amounts.asset > LIMIT) reject('That is more than the relayer carries at once.', 400);
    hashes.forEach((hash) => done.add(hash));
    try {
      const delivered = from === 'uniswap' ? await issueOnHedera(address, amounts, env) : await issueOnSepolia(address, amounts, env);
      return { to: from === 'uniswap' ? 'saucerswap' : 'uniswap', delivered, usd: amounts.usd.toString(), asset: amounts.asset.toString() };
    } catch (error) { hashes.forEach((hash) => done.delete(hash)); throw error; }
  });
  queue = work.catch(() => {});
  return work;
}
