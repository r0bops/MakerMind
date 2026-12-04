import inventory from '../../decision/fixtures/hedera-inventory-run.json' with { type: 'json' };

export const HEDERA_NETWORK = 'hedera:testnet';
export const ROBINHOOD_NETWORK = 'eip155:46630';
export const DEFAULT_HEDERA_OWNER = process.env.MAKERMIND_VERIFIED_OWNER || inventory.owner;
export const DEFAULT_VAULT = process.env.MAKERMIND_DASHBOARD_VAULT_ID || inventory.vault;
export const ROBINHOOD_OWNER = process.env.MAKERMIND_RHC_OWNER || '0x8eed9b6fbe43e34a683fb467ffbb7e6f82dbc4cb';
export const BUDGET_DATABASE_URL = process.env.MAKERMIND_EXPOSURE_DATABASE_URL || process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL || null;
export const SHIFT_DATABASE_URL = process.env.MAKERMIND_VENUE_SHIFT_DATABASE_URL || null;

export function verifiedOwner(request) {
  const url = new URL(request.url);
  return url.searchParams.get('owner') || DEFAULT_HEDERA_OWNER;
}

export function verifiedVault(request) {
  const url = new URL(request.url);
  return url.searchParams.get('vault') || DEFAULT_VAULT;
}

export function sourceMeta({ asset = null, owner = null, vault = null, network = HEDERA_NETWORK, observedAt = new Date().toISOString(), source, status = 'live', stale = false, error = null }) {
  return { asset, owner, vault, network, observedAt, source, status, stale, error };
}
