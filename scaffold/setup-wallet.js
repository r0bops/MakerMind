document.querySelector('#connect').addEventListener('click', async event => {
  const button = event.currentTarget;
  const status = document.querySelector('#wallet-status');
  button.disabled = true;
  try {
    if (!window.ethereum?.request) throw new Error('Enter your public address or enable an EVM browser wallet.');
    const [address] = await window.ethereum.request({ method: 'eth_requestAccounts' });
    if (!/^0x[0-9a-fA-F]{40}$/.test(address ?? '')) throw new Error('Select an account in your browser wallet.');
    document.querySelector('#owner').value = address;
    status.textContent = 'Owner address filled from the wallet.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

const identity = document.querySelector('#identity');
const generate = document.querySelector('#generate');
const backup = document.querySelector('#backup');
const passphrase = document.querySelector('#passphrase');
const repeat = document.querySelector('#repeat-password');
const status = document.querySelector('#identity-status');
const address = document.querySelector('#new-address');
const download = document.querySelector('#export-key');
const network = () => document.querySelector('input[name=network]:checked').value;

// Preserve unsaved input per network while keeping the two sets of wallets separate.
let shownNetwork = network();
const walletDrafts = new Map();
function updateNetworkFields() {
  if (shownNetwork !== network()) {
    const inputs = ['#owner', '#agent', '#ethereum-owner', '#owner-alias'].map(id => document.querySelector(id));
    walletDrafts.set(shownNetwork, inputs.map(input => input.value));
    const draft = walletDrafts.get(network());
    inputs.forEach((input, i) => { input.value = draft?.[i] ?? ''; });
    document.querySelector('#wallet-status').textContent = '';
    document.querySelector('#agent-status').textContent = '';
    shownNetwork = network();
  }
  const mainnet = network() === 'mainnet';
  const pilot = document.querySelector('#mainnet-pilot');
  pilot.hidden = !mainnet;
  pilot.disabled = !mainnet;
  document.querySelector('#hedera-portal').hidden = mainnet;
  document.querySelector('#agent').required = mainnet;
  document.querySelector('#agent-label').textContent = mainnet ? 'Hedera agent / executor account' : 'Agent account';
  document.querySelector('#agent-help').textContent = mainnet
    ? 'For the two-venue pilot, enter the restricted executor’s public account. The owner must be a separate account.'
    : 'Optional for the testnet starter. You can run it with only the owner’s public account.';
}
for (const radio of document.querySelectorAll('input[name=network]')) radio.addEventListener('change', updateNetworkFields);
updateNetworkFields();

document.querySelector('#new-agent').addEventListener('click', () => {
  document.querySelector('#fund-network').textContent = 'Hedera ' + network();
  if (address.value) updateAccountLink();
  identity.showModal();
});
document.querySelector('#close-identity').addEventListener('click', () => identity.close());
identity.addEventListener('close', () => {
  generate.reset();
  repeat.setCustomValidity('');
});
repeat.addEventListener('input', () => repeat.setCustomValidity(''));

function updateAccountLink() {
  document.querySelector('#account-link').href = 'https://hashscan.io/' + network() + '/account/' + address.value;
}

generate.addEventListener('submit', async event => {
  event.preventDefault();
  if (passphrase.value !== repeat.value) {
    repeat.setCustomValidity('Enter the same password in both fields.');
    repeat.reportValidity();
    return;
  }
  const button = generate.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  const password = passphrase.value;
  status.textContent = 'Encrypting the new wallet…';
  try {
    const { Wallet } = await import('/ethers.js');
    const wallet = Wallet.createRandom();
    const json = await wallet.encrypt(password);
    address.value = wallet.address;
    download.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    download.download = 'makermind-agent-' + wallet.address + '.json';
    updateAccountLink();
    generate.reset();
    generate.hidden = true;
    backup.hidden = false;
    status.textContent = '';
    if (identity.open) download.focus();
  } catch {
    status.textContent = 'Could not create the keystore. Check that npm install completed in the project and try again.';
  } finally {
    button.disabled = false;
  }
});

download.addEventListener('click', () => {
  document.querySelector('#agent').value = address.value;
  document.querySelector('#agent-status').textContent = 'Backup download requested. Save setup to check the account and continue.';
  document.querySelector('#new-agent').textContent = 'Agent backup and funding';
});
document.querySelector('#agent').addEventListener('input', () => {
  document.querySelector('#agent-status').textContent = '';
});

const importDialog = document.querySelector('#wallet-import');
const importFile = document.querySelector('#import-file');
const importInfo = document.querySelector('#import-info');
const applyImport = document.querySelector('#apply-import');
let importedWallet;

document.querySelector('#import-wallet').addEventListener('click', () => importDialog.showModal());
document.querySelector('#cancel-import').addEventListener('click', () => importDialog.close());

function resetImport() {
  importedWallet = null;
  applyImport.disabled = true;
  importInfo.textContent = '';
  document.querySelector('#import-role').hidden = true;
}

importDialog.addEventListener('close', () => {
  resetImport();
  importFile.value = '';
  document.querySelector('#import-as').value = 'agent';
});

importFile.addEventListener('change', async () => {
  resetImport();
  const file = importFile.files[0];
  if (!file) return;
  try {
    if (file.size > 1024 * 1024) throw new Error('Choose a wallet or operator JSON smaller than 1 MB.');
    const data = JSON.parse(await file.text());
    const { getAddress, ZeroAddress } = await import('/ethers.js');
    if (!importDialog.open || importFile.files[0] !== file) return;
    function evm(value) {
      try {
        if (/^0x[0-9a-f]{40}$/i.test(value) && getAddress(value) !== ZeroAddress) return getAddress(value);
      } catch { /* a mixed-case address must pass the checksum */ }
      throw new Error('The file contains an invalid wallet address.');
    }
    function account(value) {
      return typeof value === 'string' && /^0\.0\.[1-9]\d{0,18}$/.test(value) ? value : evm(value);
    }
    if (data?.version === 3 && (data.crypto || data.Crypto)?.ciphertext && typeof data.address === 'string') {
      const wallet = evm(data.address.startsWith('0x') ? data.address : '0x' + data.address);
      importedWallet = { wallet };
      document.querySelector('#import-role').hidden = false;
      importInfo.textContent = 'Public address · ' + wallet + '\nNetwork · Hedera ' + network();
    } else if (['testnet', 'mainnet'].includes(data?.network) && data.owner) {
      const owner = account(data.owner);
      const agent = data.agentAccount ? account(data.agentAccount) : '';
      if (data.network === 'mainnet' && (!agent || agent.toLowerCase() === owner.toLowerCase()))
        throw new Error('The mainnet profile needs a separate agent wallet.');
      const ethereum = data.network === 'mainnet' && data.mainnet ? evm(data.mainnet.ethereumOwner) : '';
      const alias = data.network === 'mainnet' && data.mainnet?.ownerAlias ? evm(data.mainnet.ownerAlias) : '';
      importedWallet = { network: data.network, owner, agent, ethereum, alias };
      importInfo.textContent = 'Hedera ' + data.network + '\nOwner · ' + owner + (agent ? '\nAgent · ' + agent : '') +
        (ethereum ? '\nEthereum owner · ' + ethereum : '') + (alias ? '\nHedera owner alias · ' + alias : '');
    } else {
      throw new Error('Choose an encrypted EVM wallet JSON or a MakerMind operator.json.');
    }
    applyImport.disabled = false;
  } catch (error) {
    if (importDialog.open && importFile.files[0] === file)
      importInfo.textContent = error instanceof SyntaxError ? 'Could not read this JSON file.' : error.message;
  }
});

applyImport.addEventListener('click', () => {
  if (!importedWallet) return;
  let role = 'owner';
  if (importedWallet.wallet) {
    role = document.querySelector('#import-as').value;
    document.getElementById(role).value = importedWallet.wallet;
    if (role === 'owner') document.querySelector('#owner-alias').value = '';
  } else {
    document.querySelector('input[name=network][value=' + importedWallet.network + ']').checked = true;
    updateNetworkFields();
    for (const [id, key] of [['owner', 'owner'], ['agent', 'agent'], ['ethereum-owner', 'ethereum'], ['owner-alias', 'alias']])
      document.getElementById(id).value = importedWallet[key];
  }
  importDialog.close();
  document.querySelector(role === 'owner' ? '#wallet-status' : '#agent-status').textContent =
    'Wallet details imported. Review the fields and choose Check wallets and continue.';
  document.getElementById(role).focus();
});
