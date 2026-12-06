// Runs only in the isolated faucet window. The preceding script sets its recipient.
(() => {
  if (location.origin !== 'https://portal.hedera.com' || !/^\/faucet\/?$/.test(location.pathname)) return;
  const observer = new MutationObserver(fillAddress);
  function fillAddress() {
    if (!/^\/faucet\/?$/.test(location.pathname)) return;
    const fields = Array.from(document.querySelectorAll('input')).filter(input => {
      if (!['text', 'search'].includes(input.type) || input.disabled || input.readOnly || !input.getClientRects().length) return false;
      const label = [input.placeholder, input.getAttribute('aria-label'), ...Array.from(input.labels ?? [], node => node.textContent)].join(' ');
      return /(?:wallet|evm|ethereum)\s+address/i.test(label) || /^0x/i.test(input.placeholder.trim());
    });
    if (fields.length !== 1) return;
    const field = fields[0];
    if (field.value) return;
    observer.disconnect();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, agentAddress);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
  fillAddress();
})();
