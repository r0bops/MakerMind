import { Interface, ZeroAddress, parseUnits, hexlify, toUtf8Bytes } from 'ethers';

import { rejectionMessage } from '../../decision/desk-authorization.mjs';

const CHAIN = '0x128';
const NATIVE_CHAIN = 'hedera:testnet';
const METHOD = 'hedera_signAndExecuteTransaction';
const contract = new Interface([
  'function setExecutor(address executor)',
  'function transfer(address to,uint256 amount)',
  'function approveReduction(uint256 nonce,(uint256 serial,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline) terms)',
]);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

export function matchesVaultOwner(wallet, vault) {
  return Boolean(vault.live && wallet && (wallet.kind === 'native'
    ? wallet.accountId === vault.owner : same(wallet.address, vault.ownerAddress)));
}

export async function connectBrowserWallet() {
  const provider = window.ethereum;
  if (!provider?.request) throw new Error('Install an EVM wallet for the browser option, or connect HashPack.');
  const current = await provider.request({ method: 'eth_chainId' });
  if (BigInt(current) !== BigInt(CHAIN)) {
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN }] });
    } catch (error) {
      if (error.code === 4902) {
        await provider.request({ method: 'wallet_addEthereumChain', params: [{
          chainId: CHAIN, chainName: 'Hedera Testnet', nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 },
          rpcUrls: ['https://testnet.hashio.io/api'], blockExplorerUrls: ['https://hashscan.io/testnet'],
        }] });
      } else throw error;
    }
  }
  const [address] = await provider.request({ method: 'eth_requestAccounts' });
  if (!/^0x[\da-f]{40}$/i.test(address ?? '') || BigInt(await provider.request({ method: 'eth_chainId' })) !== BigInt(CHAIN)) {
    throw new Error('Select an account on Hedera testnet in your wallet.');
  }
  return { kind: 'browser', address, provider };
}

export async function connectHashPack(projectId, onPairing, onProvider) {
  if (!projectId) throw new Error('WalletConnect is unconfigured. Set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID and restart the dashboard.');
  const [{ default: UniversalProvider }, { default: QRCode }] = await Promise.all([
    import('@walletconnect/universal-provider'), import('qrcode'),
  ]);
  const provider = await UniversalProvider.init({ projectId, metadata: {
    name: 'MakerMind', description: 'Owner controls on Hedera testnet', url: window.location.origin, icons: [],
  } });
  const display = async (uri) => onPairing({ uri, qr: await QRCode.toDataURL(uri, { margin: 2, width: 260 }) });
  provider.on('display_uri', display);
  onProvider(provider);
  try {
    const session = await provider.connect({ namespaces: {
      hedera: { chains: [NATIVE_CHAIN], methods: [METHOD], events: ['accountsChanged', 'chainChanged'] },
    } });
    const account = session?.namespaces?.hedera?.accounts.find((id) => /^hedera:testnet:0\.0\.\d+$/.test(id));
    if (!account) {
      await provider.disconnect();
      throw new Error('Choose a Hedera testnet account in HashPack.');
    }
    return { kind: 'native', accountId: account.split(':')[2], sessionAccount: account, provider };
  } finally {
    provider.off('display_uri', display);
  }
}

export function parseDeposit(input, decimals) {
  if (typeof input !== 'string' || !/^\d+(?:\.\d+)?$/.test(input)) throw new Error('Enter a positive token amount.');
  try {
    const units = parseUnits(input, decimals);
    if (units <= 0n || units > 9223372036854775807n) throw new Error('Invalid HTS amount');
    return units;
  } catch {
    throw new Error('Use a positive amount with at most ' + decimals + ' decimal places.');
  }
}

export async function submitOwnerAction(wallet, vault, action) {
  if (!matchesVaultOwner(wallet, vault)) throw new Error('Connect the verified testnet owner before submitting.');
  const { type, asset, units, nonce, terms } = action;
  const configuredAsset = asset && vault.assets.find(({ id }) => id === asset.id);
  if (!['pause', 'deposit', 'approveReduction'].includes(type) || (type === 'deposit' && (!configuredAsset || !same(asset.address, configuredAsset.address)))) {
    throw new Error('Unsupported owner action.');
  }
  if (type === 'pause' && !vault.executor) throw new Error('The desk is already paused.');
  if (type === 'approveReduction') {
    if (!vault.live || !/^\d+$/.test(String(nonce)) || !terms || !/^\d+$/.test(String(terms.serial))) {
      throw new Error('Only a live vault with exact reduction terms can be approved.');
    }
    if (Number(terms.deadline) <= Date.now() / 1000) throw new Error('The decision approval has expired.');
  }
  const data = type === 'pause' ? contract.encodeFunctionData('setExecutor', [ZeroAddress])
    : type === 'approveReduction' ? contract.encodeFunctionData('approveReduction', [BigInt(nonce), {
      serial: BigInt(terms.serial), liquidity: BigInt(terms.liquidity), amount0Min: BigInt(terms.amount0Min),
      amount1Min: BigInt(terms.amount1Min), deadline: BigInt(terms.deadline),
    }])
      : contract.encodeFunctionData('transfer', [vault.address, units]);
  const contractAction = type === 'pause' || type === 'approveReduction';
  if (wallet.kind === 'personal') {
    if (!vault.supportedPair || !same(vault.address, wallet.vaultAddress)) throw new Error('Verify your personal vault before signing.');
    return wallet.submit({ to: contractAction ? vault.address : asset.address, data, value: 0n }, action);
  }
  if (wallet.kind === 'browser') {
    const [accounts, chain] = await Promise.all([
      wallet.provider.request({ method: 'eth_accounts' }), wallet.provider.request({ method: 'eth_chainId' }),
    ]);
    if (BigInt(chain) !== BigInt(CHAIN) || !same(accounts[0], vault.ownerAddress)) {
      throw new Error('Reconnect the owner on Hedera testnet before signing.');
    }
    return wallet.provider.request({ method: 'eth_sendTransaction', params: [{
      from: wallet.address, to: contractAction ? vault.address : asset.address, data, value: '0x0',
    }] });
  }
  const activeSession = wallet.provider.session?.namespaces?.hedera?.accounts ?? [];
  if (!activeSession.includes(wallet.sessionAccount)) throw new Error('The HashPack session has changed.');
  const { AccountId, Client, ContractExecuteTransaction, Hbar, TransactionId, TransferTransaction } = await import('@hiero-ledger/sdk');
  const transaction = contractAction
    ? new ContractExecuteTransaction().setContractId(vault.vault).setGas(type === 'pause' ? 400000 : 1200000)
      .setFunctionParameters(Uint8Array.from(data.slice(2).match(/../g).map((byte) => parseInt(byte, 16))))
    : new TransferTransaction().addTokenTransfer(asset.id, wallet.accountId, -units)
      .addTokenTransfer(asset.id, vault.vault, units);
  const client = Client.forTestnet();
  try {
    const frozen = transaction.setTransactionId(TransactionId.generate(AccountId.fromString(wallet.accountId)))
      .setMaxTransactionFee(new Hbar(2)).freezeWith(client);
    const transactionList = btoa(String.fromCharCode(...frozen.toBytes()));
    const result = await wallet.provider.request({ method: METHOD, params: {
      signerAccountId: wallet.sessionAccount, transactionList,
    } }, NATIVE_CHAIN);
    if (!result?.transactionId) throw new Error('HashPack returned no Hedera transaction ID.');
    return result.transactionId;
  } finally {
    client.close();
  }
}

export async function signDecisionRejection(wallet, vault, decision) {
  if (!['browser', 'personal'].includes(wallet?.kind) || !matchesVaultOwner(wallet, vault) ||
      decision.owner !== vault.owner || decision.vault !== vault.vault || decision.network !== NATIVE_CHAIN) {
    throw new Error('Connect the owner’s Hedera testnet browser wallet to reject this decision.');
  }
  if (wallet.kind === 'personal') {
    if (!same(vault.address, wallet.vaultAddress)) throw new Error('Verify your personal vault before signing.');
    return wallet.signMessage(rejectionMessage(decision));
  }
  const [accounts, chain] = await Promise.all([
    wallet.provider.request({ method: 'eth_accounts' }), wallet.provider.request({ method: 'eth_chainId' }),
  ]);
  if (BigInt(chain) !== BigInt(CHAIN) || !same(accounts[0], wallet.address)) throw new Error('Reconnect the owner before signing.');
  return wallet.provider.request({ method: 'personal_sign', params: [hexlify(toUtf8Bytes(rejectionMessage(decision))), wallet.address] });
}

export async function confirmReceipt(id, attempts = 12) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const receipt = await fetch('/api/receipt?id=' + encodeURIComponent(id), { cache: 'no-store' }).then((result) => result.json());
      if (receipt.status === 'success' || receipt.status === 'failed') return receipt;
    } catch {
      // Keep the pending transaction available when Mirror Node or the browser is temporarily offline.
    }
    if (attempt !== attempts - 1) await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  return { status: 'pending' };
}
