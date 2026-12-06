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
if (location.hash === '#custody') document.getElementById('custody')?.focus();
