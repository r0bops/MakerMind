import { belowReserve, validReserve } from './reserve-rule.mjs';

const advanced = document.querySelector('#advanced');
const modules = document.querySelector('#modules');
const providers = document.querySelector('#providers');

for (const select of document.querySelectorAll('.role-card select')) {
  select.addEventListener('change', () => {
    const group = select.selectedOptions[0]?.parentElement.label;
    if (select.value === 'custom') {
      advanced.open = modules.open = true;
    } else if (['OpenAI', 'Anthropic', 'OpenCode Go'].includes(group)) {
      advanced.open = providers.open = true;
    }
  });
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
