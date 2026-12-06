import desk from '../packages/decision/fixtures/hedera-depeg-desk-run.json' with { type: 'json' };
import { networks } from './operator-profile.mjs';

// The starter checks account and custody data. A custom Analyst can also supply a pool quote.
export async function propose({ owner, agent, network, desk: settings }) {
  if (!agent || network !== 'testnet') {
    return { action: 'HOLD', reason: 'The starter has account balances only. Evaluating a liquidity change requires a selected LP position and a current pool quote.' };
  }

  const holder = settings?.custodyAccount || owner.accountId;
  const label = settings?.custodyAccount ? 'Observed custody account ' + holder : 'The owner wallet';
  const url = new URL('/api/v1/accounts/' + holder + '/nfts', networks.testnet);
  url.searchParams.set('token.id', desk.position.nft);
  url.searchParams.set('limit', '1');
  let position;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('NFT lookup unavailable');
    const { nfts } = await response.json();
    if (!Array.isArray(nfts)) throw new Error('Incomplete NFT listing');
    [position] = nfts;
    if (position && (position.deleted !== false || position.token_id !== desk.position.nft ||
      position.account_id !== holder || !Number.isSafeInteger(position.serial_number))) throw new Error('Unverified NFT');
  } catch {
    return { action: 'ESCALATE', reason: 'Both accounts are active. The SaucerSwap position lookup was unavailable, so the starter could not verify an LP position.' };
  }
  return {
    action: 'HOLD',
    reason: position
      ? label + ' holds SaucerSwap V2 position NFT #' + position.serial_number + '. The starter needs the position’s pool quote and liquidity data to evaluate a change.'
      : label + ' holds no SaucerSwap V2 position NFT directly. To evaluate a live LP, configure your agent module with its position or custody vault and current pool quote.',
  };
}
