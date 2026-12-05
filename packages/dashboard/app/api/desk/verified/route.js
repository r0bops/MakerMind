import { DEFAULT_HEDERA_OWNER, DEFAULT_VAULT, HEDERA_NETWORK, verifiedOwner, verifiedVault } from '../../../../lib/verified.js';
import { aggregateSourceStatus, chainObservedAt } from '../../../../lib/source-status.js';

import { GET as readChain } from '../chain/route.js';
import { GET as readExposure } from '../exposure/route.js';
import { GET as readScoring } from '../scoring/route.js';
import { GET as readShifts } from '../shifts/route.js';
import { GET as readVault } from '../../vault/route.js';

export const dynamic = 'force-dynamic';

async function readJson(handler, request) {
  const response = await handler(request);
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
    readJson(readChain, request),
    readJson(readExposure, request),
    readJson(readShifts, request),
    readJson(readScoring, request),
    readJson(readVault, new Request(vaultRequest)),
  ]);
  const result = (item) => item.status === 'fulfilled' ? item.value : null;
  const failure = (item) => item.status === 'rejected' ? item.reason?.message ?? 'Unavailable' : null;
  const chainBody = result(chain);
  const position = chainBody?.robinhoodPosition ?? null;
  const descriptors = {
    chain: {
      status: chainBody?.source?.status ?? 'unavailable',
      source: 'desk-chain',
      observedAt: chainObservedAt(chainBody),
      stale: chainBody?.source?.status === 'cached' || chainBody?.source?.stale === true,
      error: failure(chain) ?? chainBody?.source?.error ?? null,
    },
    exposure: exposure.status === 'fulfilled' ? { status: exposure.value.status, source: exposure.value.source, observedAt: exposure.value.observedAt ?? null, error: exposure.value.reason ?? null } : { status: 'unavailable', source: 'owner-exposure-ledger', observedAt: null, error: failure(exposure) },
    shifts: shifts.status === 'fulfilled' ? { status: shifts.value.status, source: shifts.value.source, observedAt: shifts.value.observedAt ?? null, error: shifts.value.reason ?? null } : { status: 'unavailable', source: 'venue-settlement-journal', observedAt: null, error: failure(shifts) },
    scoring: scoring.status === 'fulfilled' ? { status: scoring.value.verified ? 'verified' : scoring.value.commitVerified === null ? 'unavailable' : 'mismatch', source: 'quant-scoring', observedAt } : { status: 'unavailable', source: 'quant-scoring', observedAt: null, error: failure(scoring) },
    vault: vaultState.status === 'fulfilled' ? { status: vaultState.value.vault?.live ? 'live' : 'unavailable', source: 'hedera-testnet-vault-read', observedAt: vaultState.value.vault?.fetchedAt ? new Date(vaultState.value.vault.fetchedAt).toISOString() : null, error: vaultState.value.vault?.live ? null : 'The vault read did not confirm live state.' } : { status: 'unavailable', source: 'hedera-testnet-vault-read', observedAt: null, error: failure(vaultState) },
  };
  const positions = [position, chainBody?.saucerswapPosition, chainBody?.sepoliaPosition];
  if (chainBody?.fundedDesk?.demoPosition) positions.push(chainBody.fundedDesk.demoPosition);
  const status = aggregateSourceStatus(descriptors, positions);
  return Response.json({
    schemaVersion: 1,
    verified: true,
    owner: owner ?? DEFAULT_HEDERA_OWNER,
    vault,
    asset: { id: asset, pair: chainBody?.source?.pair ?? null },
    network: HEDERA_NETWORK,
    observedAt,
    source: { status, ...descriptors },
    position,
    chain: chainBody,
    exposure: result(exposure) ?? (exposure.status === 'rejected' ? { status: 'unavailable', reason: failure(exposure), source: 'owner-exposure-ledger' } : null),
    shifts: result(shifts) ?? (shifts.status === 'rejected' ? { status: 'unavailable', reason: failure(shifts), source: 'venue-settlement-journal', shifts: [] } : null),
    scoring: result(scoring) ?? (scoring.status === 'rejected' ? { status: 'unavailable', reason: failure(scoring), source: 'quant-scoring' } : null),
    vaultState: result(vaultState)?.vault ?? null,
  }, { headers: { 'Cache-Control': 'no-store' } });
}
