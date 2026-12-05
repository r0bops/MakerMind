import { Contract, ContractFactory, Interface, JsonRpcProvider, Wallet, ZeroAddress, formatEther, formatUnits, getAddress, keccak256, parseEther, sha256, toBeHex, toUtf8Bytes } from 'ethers';
import { MINT_TERMS } from '../../decision/range-receipt.mjs';
import { preflightHederaSigning } from '../../decision/hedera-fee.mjs';
import market from '../../decision/fixtures/hedera-depeg-market-run.json';
import desk from '../../decision/fixtures/hedera-depeg-desk-run.json';

const toAddress = id => getAddress(toBeHex(BigInt(id.split('.')[2]), 20));
export const tokens = [market.base, market.quote].map(toAddress);
export const symbols = ['mmrUSDC', 'mmrUSD'];
export const executor = '0x101fd4c684bc79cd8d132643db00ccb9aadd1ef2';
export const tokenAbi = new Interface([
  'function balanceOf(address) view returns(uint256)', 'function allowance(address,address) view returns(uint256)',
  'function approve(address,uint256) returns(bool)', 'function transfer(address,uint256) returns(bool)',
]);
export const vaultAbi = new Interface([
  'constructor(address,address,address,address,address,uint24)', 'function owner() view returns(address)',
  'function executor() view returns(address)', 'function withdrawOnly() view returns(bool)',
  'function setExecutor(address)', 'function associateAssets()', 'function startHeartbeat(uint256)',
  'function withdrawInventory(uint256,uint256)', 'function withdrawHbar(uint256)', 'function withdrawPosition(uint256)',
  'function approvedMint() view returns(bytes32)', 'function mintNonce() view returns(uint256)',
  `function approveMint(uint256,${MINT_TERMS})`, `function executeMint(uint256,${MINT_TERMS}) payable`,
]);
// Older bookmarks can still select a wallet that already exists on this device.
export function savedWalletId() {
  const oldCode = new URLSearchParams(location.hash.slice(1)).get('invite');
  if (oldCode && /^[a-f0-9]{64}$/.test(oldCode)) {
    const oldId = sha256(toUtf8Bytes(oldCode)).slice(2);
    if (readRecord(oldId)) return oldId;
  }
  return localStorage.getItem('makermind.judge.last');
}
export function savedWallets() {
  const prefix = 'makermind.judge.v1.';
  return Object.keys(localStorage).filter(key => key.startsWith(prefix)).map(key => {
    const id = key.slice(prefix.length);
    return { id, address: readRecord(id).address };
  });
}
const storageKey = id => 'makermind.judge.v1.' + id;
export function readRecord(id) { return JSON.parse(localStorage.getItem(storageKey(id)) || 'null'); }
export function saveRecord(id, record) { localStorage.setItem(storageKey(id), JSON.stringify(record)); }

export async function unlockAccount(id, password, backup) {
  return navigator.locks.request(storageKey(id), async () => {
    const record = readRecord(id);
    if (record) {
      const wallet = await Wallet.fromEncryptedJson(record.keystore, password);
      if (wallet.address !== record.address) throw new Error('The saved wallet address does not match the key.');
      return wallet;
    }
    if (backup) {
      const data = JSON.parse(await backup.text());
      const keystore = JSON.stringify(data);
      const wallet = await Wallet.fromEncryptedJson(keystore, password);
      const restored = { address: wallet.address, keystore };
      if (data.judge?.deploymentHash) {
        const provider = testnet();
        try {
          const [tx, receipt, expected] = await Promise.all([provider.getTransaction(data.judge.deploymentHash),
            provider.getTransactionReceipt(data.judge.deploymentHash), vaultDeployment(wallet.address)]);
          if (tx?.from !== wallet.address || tx.to !== null || tx.data !== expected.data ||
              receipt?.status !== 1 || !receipt.contractAddress) throw new Error('Could not verify the saved vault deployment.');
          restored.vault = receipt.contractAddress;
          restored.deploymentHash = tx.hash;
        } finally { provider.destroy(); }
      }
      saveRecord(id, restored);
      return wallet;
    }
    const wallet = Wallet.createRandom();
    saveRecord(id, { address: wallet.address, keystore: await wallet.encrypt(password) });
    return wallet;
  });
}

export function testnet() { return new JsonRpcProvider('https://testnet.hashio.io/api', 296); }

export async function holdings(provider, address) {
  const [hbar, ...amounts] = await Promise.all([provider.getBalance(address),
    ...tokens.map(token => new Contract(token, tokenAbi, provider).balanceOf(address))]);
  return [formatEther(hbar), ...amounts.map(x => formatUnits(x, 6))];
}

export async function vaultDeployment(owner) {
  const response = await fetch('/contracts/mandate-vault.hex');
  if (!response.ok) throw new Error('Vault bytecode is unavailable.');
  const bytecode = (await response.text()).trim();
  if (keccak256(bytecode) !== '0xce9fe18a800e7aee83d0e28132417ba09e2e52f952778b6293f775a5c238d1f8')
    throw new Error('Vault bytecode failed verification.');
  return new ContractFactory(vaultAbi, bytecode).getDeployTransaction(owner, ...tokens,
    toAddress(desk.position.nft), toAddress(desk.position.manager), market.fee);
}

export async function reviewTransaction(wallet, provider, tx) {
  const [network, balance, estimate, gasPrice] = await Promise.all([provider.getNetwork(),
    provider.getBalance(wallet.address), provider.estimateGas({ ...tx, from: wallet.address }), provider.send('eth_gasPrice', [])]);
  const gasLimit = estimate * 12n / 10n;
  preflightHederaSigning({ chainId: network.chainId, accounts: [wallet.address], address: wallet.address,
    expectedSigner: wallet.address, gas: gasLimit, gasPrice, value: tx.value ?? 0n, balance });
  return { ...tx, chainId: 296, type: 2, gasLimit, maxFeePerGas: BigInt(gasPrice), maxPriorityFeePerGas: 0n };
}

export async function sendReviewed(id, wallet, provider, review, extra) {
  return navigator.locks.request(storageKey(id), async () => {
    const record = readRecord(id);
    if (record.pending) throw new Error('Check the pending transaction first.');
    if (extra.kind === 'deploy' && record.vault) throw new Error('This wallet already has a vault.');
    if (record.address !== wallet.address) throw new Error('Unlock the owner wallet first.');
    const nonce = await provider.getTransactionCount(wallet.address, 'pending');
    const signed = await wallet.signTransaction({ ...review, nonce });
    const pending = { signed, hash: keccak256(signed), ...extra };
    saveRecord(id, { ...record, pending });
    return pending;
  });
}

export async function settlePending(id, provider) {
  return navigator.locks.request(storageKey(id), async () => {
    const record = readRecord(id);
    if (!record.pending) return record;
    const { signed, hash, kind, approval } = record.pending;
    let receipt = await provider.getTransactionReceipt(hash);
    if (!receipt) {
      // If the POST response was lost, retry the identical signed bytes.
      try { await provider.broadcastTransaction(signed); }
      catch (error) {
        if (error.code === 'INSUFFICIENT_FUNDS' || error.code === 'NONCE_EXPIRED') {
          receipt = await provider.getTransactionReceipt(hash);
          if (!receipt) throw new Error('The relay rejected this transaction. Verify its HashScan receipt and wallet balance.');
        }
      }
      receipt ??= await provider.getTransactionReceipt(hash);
    }
    if (!receipt) return record;
    const next = { ...record, pending: null, lastTx: { hash, success: receipt.status === 1 } };
    if (receipt.status === 1 && kind === 'deploy') {
      next.vault = receipt.contractAddress;
      next.deploymentHash = hash;
    }
    if (receipt.status === 1 && kind === 'approveMint') next.approval = approval;
    saveRecord(id, next);
    return next;
  });
}

export async function prepareOwnerAction(kind, wallet, provider, record, serial) {
  if (kind === 'deploy') {
    if (record.vault) throw new Error('This wallet already has a vault.');
    return { tx: await vaultDeployment(wallet.address) };
  }
  const vault = new Contract(record.vault, vaultAbi, provider);
  if (getAddress(await vault.owner()) !== wallet.address) throw new Error('This wallet does not own the selected vault.');
  const invoke = (name, args = []) => ({ tx: { to: record.vault, data: vaultAbi.encodeFunctionData(name, args) } });
  if (kind === 'delegate' || kind === 'revoke') return invoke('setExecutor', [kind === 'delegate' ? executor : ZeroAddress]);
  if (kind === 'associate') return invoke('associateAssets');
  if (kind === 'fundFees') return { tx: { to: record.vault, value: parseEther('1') } };
  if (kind === 'heartbeat') return invoke('startHeartbeat', [600]);
  if (kind === 'withdrawPosition') {
    if (!/^[1-9]\d*$/.test(serial)) throw new Error('Enter the LP NFT serial.');
    return invoke(kind, [serial]);
  }
  if (kind === 'withdrawInventory') {
    const amounts = await Promise.all(tokens.map(token => new Contract(token, tokenAbi, provider).balanceOf(record.vault)));
    return invoke(kind, amounts);
  }
  if (kind === 'withdrawHbar') return invoke(kind, [await provider.getBalance(record.vault)]);
  if (kind === 'approve0' || kind === 'approve1') return { tx: {
    to: tokens[Number(kind.slice(-1))], data: tokenAbi.encodeFunctionData('approve', [record.vault, 5_000_000n]),
  } };
  if (kind === 'approveMint') {
    const quote = await fetch('/api/judge/mint?vault=' + record.vault, { cache: 'no-store' }).then(r => r.json());
    if (!quote.terms) throw new Error(quote.error);
    if (quote.terms[2] !== '5000000' || quote.terms[3] !== '5000000') throw new Error('Mint caps changed.');
    return { ...invoke(kind, [quote.nonce, quote.terms]), approval: quote };
  }
  throw new Error('Unknown owner action.');
}
