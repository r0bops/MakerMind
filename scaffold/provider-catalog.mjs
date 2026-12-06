// Shared by the local setup page and the worker. Prefixes are hints, never authentication.
export const catalog = {
  opencode: { label: 'OpenCode Go', variable: 'OPENCODE_API_KEY', endpoint: 'https://opencode.ai/inference/go/systemone/v1/systemone' },
  openai: { label: 'OpenAI', variable: 'OPENAI_API_KEY', endpoint: 'https://api.openai.com/v1/chat/completions' },
  anthropic: { label: 'Anthropic', variable: 'ANTHROPIC_API_KEY', endpoint: 'https://api.anthropic.com/v1/messages' },
  google: { label: 'Google Gemini', variable: 'GEMINI_API_KEY', endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions' },
  openrouter: { label: 'OpenRouter', variable: 'OPENROUTER_API_KEY', endpoint: 'https://openrouter.ai/api/v1/chat/completions' },
  groq: { label: 'Groq', variable: 'GROQ_API_KEY', endpoint: 'https://api.groq.com/openai/v1/chat/completions' },
  deepseek: { label: 'DeepSeek', variable: 'DEEPSEEK_API_KEY', endpoint: 'https://api.deepseek.com/chat/completions' },
  mistral: { label: 'Mistral', variable: 'MISTRAL_API_KEY', endpoint: 'https://api.mistral.ai/v1/chat/completions' },
  local: { label: 'Local model server', customEndpoint: true },
  other: { label: 'Custom API endpoint', customEndpoint: true },
};

export const providerGroups = {
  'Model providers': ['openai', 'anthropic', 'google', 'deepseek', 'mistral'],
  'Hosted inference and gateways': ['opencode', 'openrouter', 'groq'],
  'Local and custom endpoints': ['local', 'other'],
};
const isLoopback = host => ['localhost', '127.0.0.1', '[::1]'].includes(host);

export function suggestProvider(key) {
  const prefixes = [['sk-ant-', 'anthropic'], ['sk-or-v1-', 'openrouter'], ['sk-proj-', 'openai'],
    ['gsk_', 'groq'], ['AIza', 'google']];
  return prefixes.find(([prefix]) => key.startsWith(prefix))?.[1] || '';
}

export function acceptsLocalRequestsWithoutKey(model) {
  return catalog[model.provider]?.customEndpoint && isLoopback(new URL(model.endpoint).hostname);
}

export function connectionModel(connection) {
  const { provider, model, endpoint } = connection ?? {};
  if (!Object.hasOwn(catalog, provider)) throw new Error('Choose the provider that issued your API key.');
  if (!model || !/^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,199}$/.test(model)) throw new Error('Enter the model ID shown by your provider.');
  let url = catalog[provider].endpoint;
  const custom = catalog[provider].customEndpoint;
  const format = custom ? connection.format ?? 'chat' : 'chat';
  const auth = custom ? connection.auth ?? (format === 'messages' ? 'x-api-key' : 'bearer') : 'bearer';
  if (!['chat', 'messages'].includes(format) || !['bearer', 'x-api-key', 'api-key'].includes(auth)) {
    throw new Error('Choose a supported API format and authentication header.');
  }
  if (custom) {
    let target;
    try { target = new URL(endpoint); } catch { throw new Error('Enter the full inference endpoint URL.'); }
    const loopback = isLoopback(target.hostname);
    if (provider === 'local' && !loopback) throw new Error('Use a localhost URL or choose Custom API endpoint.');
    if (!(target.protocol === 'https:' || (loopback && target.protocol === 'http:')) ||
        target.username || target.password || target.search || target.hash || target.pathname === '/') {
      throw new Error('Use a full HTTPS endpoint, or HTTP on localhost, without credentials or a query string.');
    }
    url = target.href;
  }
  return { id: 'connected', model, label: catalog[provider].label + ' · ' + model, provider, endpoint: url, format, auth,
    chat: !['anthropic', 'opencode'].includes(provider) };
}
