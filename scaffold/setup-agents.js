import { catalog, suggestProvider } from './provider-catalog.mjs';
import { belowReserve, validReserve } from './reserve-rule.mjs';

const advanced = document.querySelector('#advanced');
const modules = document.querySelector('#modules');
for (const fields of document.querySelectorAll('.model-connection')) {
  const role = fields.dataset.role;
  const select = document.getElementById(role);
  const key = document.getElementById(role + '-key');
  const provider = document.getElementById(role + '-provider');
  const config = fields.querySelector('.connection-config');
  const endpoint = fields.querySelector('.endpoint-settings');
  const target = document.getElementById(role + '-endpoint');
  const format = document.getElementById(role + '-format');
  const auth = document.getElementById(role + '-auth');
  const connect = document.querySelector('[data-connect="' + role + '"]');
  const model = document.getElementById(role + '-model');
  const status = fields.querySelector('.key-status');
  const destination = fields.querySelector('.destination');
  const originalStatus = status.textContent;
  const originalSelection = select.value;
  let manual = Boolean(provider.value);
  function display() {
    const connected = select.value === 'connected';
    const preset = Object.keys(catalog).find(id => catalog[id].label === select.selectedOptions[0]?.parentElement.label);
    fields.hidden = fields.disabled = !connected && !preset;
    config.hidden = !connected;
    provider.required = model.required = connected;
    provider.disabled = model.disabled = !connected;
    const custom = connected && catalog[provider.value]?.customEndpoint;
    endpoint.hidden = endpoint.disabled = !custom;
    connect.hidden = !['starter', 'rules'].includes(select.value);
    target.placeholder = provider.value === 'local' ? 'http://localhost:11434/v1/chat/completions' :
      format.value === 'messages' ? 'https://your-provider.example/v1/messages' : 'https://your-provider.example/v1/chat/completions';
    target.required = custom;
    const info = catalog[connected ? provider.value : preset];
    const url = custom ? target.value : info?.endpoint;
    destination.textContent = url ? 'Key destination · ' + url : 'Select the service that issued the key.';
    if (preset === 'openai') destination.textContent = 'Key destination · https://api.openai.com/v1/decisions';
  }
  select.addEventListener('change', () => {
    key.value = '';
    key.setCustomValidity('');
    status.textContent = select.value === originalSelection ? originalStatus : 'Enter a key or use a key already saved for this provider.';
    if (select.value === 'custom') advanced.open = modules.open = true;
    display();
  });
  key.addEventListener('input', () => {
    const guess = suggestProvider(key.value.trim());
    if (select.value === 'connected' && !manual) provider.value = guess;
    status.textContent = !key.value ? 'A saved key can be reused for the same provider.' : guess
      ? 'Key format suggests ' + catalog[guess].label + '. Check the destination below.'
      : 'Shared or unfamiliar key format. Confirm the provider before saving.';
    display();
  });
  provider.addEventListener('change', () => { manual = Boolean(provider.value); display(); });
  connect.addEventListener('click', () => {
    select.value = 'connected';
    select.dispatchEvent(new Event('change'));
    key.focus();
  });
  format.addEventListener('change', () => { auth.value = format.value === 'messages' ? 'x-api-key' : 'bearer'; display(); });
  target.addEventListener('input', display);
  display();
}
document.getElementById('edit-reserve').addEventListener('click', () => {
  advanced.open = true;
  document.getElementById('reserve').focus();
});

const preview = document.querySelector('.reserve-preview');
if (preview) {
  const input = document.getElementById('reserve');
  const outcome = document.getElementById('reserve-outcome');
  function update() {
    if (!validReserve(input.value)) {
      outcome.textContent = 'Enter a nonnegative amount with up to eight decimal places.';
    } else {
      outcome.textContent = belowReserve(preview.dataset.balance, input.value)
        ? 'VETO · The observed balance is below this reserve.'
        : 'Reserve met · The proposal can continue to risk review.';
    }
  }
  for (const button of preview.querySelectorAll('button')) {
    button.addEventListener('click', () => {
      input.value = button.id === 'try-veto' ? button.value : preview.dataset.saved;
      update();
    });
  }
  input.addEventListener('input', update);
  update();
}
if (['#custody', '#reserve'].includes(location.hash)) {
  advanced.open = true;
  document.getElementById(location.hash.slice(1))?.focus();
}
