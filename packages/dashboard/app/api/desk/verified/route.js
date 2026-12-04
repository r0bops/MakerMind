import { DEFAULT_HEDERA_OWNER, DEFAULT_VAULT, HEDERA_NETWORK, verifiedOwner, verifiedVault } from '../../../../lib/verified.js';

export const dynamic = 'force-dynamic';

async function get(request, path) {
  const url = new URL(request.url);
  url.pathname = path;
  const response = await fetch(url, { cache: 'no-store' });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(body?.reason ?? body?.error ?? `HTTP ${response.status}`), { body, status: response.status });
  return body;
}

export async function GET(request) {
  const owner = verifiedOwner(request);
  const vault = verifiedVault(request);
  const asset = new URL(request.url).searchParams.get('asset') ?? 'nvda';
  const observedAt = new Date().toISOString();
  const vaultRequest = new URL(request.url);
  vaultRequest.pathname = '/api/vault';
  vaultRequest.searchParams.set('vault', vault);
  const [chain, exposure, shifts, scoring, vaultState] = await Promise.allSettled([
    get(request, '/api/desk/chain'),
    get(request, '/api/desk/exposure'),
    get(request, '/api/desk/shifts'),
    get(request, '/api/desk/scoring'),
    fetch(vaultRequest, { cache: 'no-store' }).then(async (response) => {
      const body = await response.json();
      if (!response.ok) throw Object.assign(new Error(body?.error ?? `HTTP ${response.status}`), { body });
      return body;
    }),
  ]);
  const result = (item) => item.status === 'fulfilled' ? item.value : null;
  const failure = (item) => item.status === 'rejected' ? item.reason?.message ?? 'Unavailable' : null;
  const descriptors = {
    chain: chain.status === 'fulfilled' ? { status: 'live', source: 'desk-chain', observedAt: chain.value?.servedAt ?? chain.value?.source?.observedAt ?? observedAt } : { status: 'unavailable', source: 'desk-chain', observedAt: null, error: failure(chain) },
    exposure: exposure.status === 'fulfilled' ? { status: exposure.value.status, source: exposure.value.source, observedAt: exposure.value.observedAt ?? null, error: exposure.value.reason ?? null } : { status: 'unavailable', source: 'owner-exposure-ledger', observedAt: null, error: failure(exposure) },
    shifts: shifts.status === 'fulfilled' ? { status: shifts.value.status, source: shifts.value.source, observedAt: shifts.value.observedAt ?? null, error: shifts.value.reason ?? null } : { status: 'unavailable', source: 'venue-settlement-journal', observedAt: null, error: failure(shifts) },
    scoring: scoring.status === 'fulfilled' ? { status: scoring.value.verified ? 'verified' : scoring.value.commitVerified === null ? 'unavailable' : 'mismatch', source: 'quant-scoring', observedAt } : { status: 'unavailable', source: 'quant-scoring', observedAt: null, error: failure(scoring) },
    vault: vaultState.status === 'fulfilled' ? { status: vaultState.value.vault?.live ? 'live' : 'unavailable', source: 'hedera-testnet-vault-read', observedAt: vaultState.value.vault?.fetchedAt ? new Date(vaultState.value.vault.fetchedAt).toISOString() : null, error: vaultState.value.vault?.live ? null : 'The vault read did not confirm live state.' } : { status: 'unavailable', source: 'hedera-testnet-vault-read', observedAt: null, error: failure(vaultState) },
  };
  const chainBody = result(chain);
  const position = chainBody?.robinhoodPosition ?? null;
  return Response.json({
    schemaVersion: 1,
    verified: true,
    owner: owner ?? DEFAULT_HEDERA_OWNER,
    vault,
    asset: { id: asset, pair: chainBody?.source?.pair ?? null },
    network: HEDERA_NETWORK,
    observedAt,
    source: { status: position?.status === 'unavailable' ? 'partial' : 'live', ...descriptors },
    position,
    chain: chainBody,
    exposure: result(exposure) ?? (exposure.status === 'rejected' ? { status: 'unavailable', reason: failure(exposure), source: 'owner-exposure-ledger' } : null),
    shifts: result(shifts) ?? (shifts.status === 'rejected' ? { status: 'unavailable', reason: failure(shifts), source: 'venue-settlement-journal', shifts: [] } : null),
    scoring: result(scoring) ?? (scoring.status === 'rejected' ? { status: 'unavailable', reason: failure(scoring), source: 'quant-scoring' } : null),
    vaultState: result(vaultState)?.vault ?? null,
  }, { headers: { 'Cache-Control': 'no-store' } });
}
