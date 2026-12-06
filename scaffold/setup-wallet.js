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
