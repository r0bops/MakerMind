// Loaded only for a missing EVM address on Hedera testnet.
const recipient = document.querySelector('#recipient').textContent;
const copyButton = document.querySelector('#copy-address');
const status = document.querySelector('#funding-status');
const form = document.querySelector('form[action$="/resume"]');
document.querySelector('#recipient').addEventListener('dragstart', event => {
  event.dataTransfer.setData('text/plain', recipient);
  event.dataTransfer.effectAllowed = 'copy';
});
const waiting = 'Keep this tab open. Your agent will run when Hedera indexes the funded account.';
status.textContent = waiting;
copyButton.hidden = false;
copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(recipient);
    copyButton.textContent = 'Address copied';
  } catch {
    copyButton.textContent = 'Select the address above to copy it';
  }
});

async function checkFunding() {
  let retryMs = 8000;
  try {
    const response = await fetch('https://testnet.mirrornode.hedera.com/api/v1/accounts/' + encodeURIComponent(recipient), {
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const record = await response.json();
      if (record.deleted === false && record.evm_address?.toLowerCase() === recipient.toLowerCase() &&
          /^0\.0\.[1-9]\d*$/.test(record.account) && record.balance?.balance > 0) {
        status.textContent = 'Funding detected. Starting your agent…';
        form.requestSubmit();
        return;
      }
    } else if (response.status !== 404) {
      throw new Error('Account lookup unavailable');
    }
    status.textContent = waiting;
  } catch {
    status.textContent = 'Hedera’s account lookup is unavailable. This tab will try again.';
    retryMs = 30000;
  }
  setTimeout(checkFunding, retryMs);
}
checkFunding();
