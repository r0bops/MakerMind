// The test-dollar token new desks are funded with, and the message a wallet signs to ask for it.
// Kept free of the Hedera SDK so the browser can import it.
import capital from './fixtures/desk-capital-token.json' with { type: 'json' };

export const CAPITAL_TOKEN = Object.freeze(capital);
// Opening a position costs the wallet about 6 test HBAR in fees.
export const FAUCET_LIMITS = Object.freeze({ min: 1_000, max: 1_000_000, hbar: 10 });
export const hederaAddress = (id) => `0x${BigInt(id.split('.')[2]).toString(16).padStart(40, '0')}`;

// `assetValue` is the part of the capital, in whole mUSD, that arrives as the asset token so the wallet can open a balanced pool position.
export const faucetClaimMessage = (address, amount, assetValue = 0) =>
  ['MakerMind desk funding', 'Hedera testnet (296)', address.toLowerCase(), `${amount} ${capital.symbol}`,
    ...(assetValue ? [`${assetValue} of it as ${capital.asset.symbol}`] : [])].join('\n');

/** mUSD per one asset token, from the pool's current square-root price. */
export function poolPrice(sqrtPriceX96) {
  const ratio = (Number(sqrtPriceX96) / 2 ** 96) ** 2; // token1 per token0, both with the same decimals
  return capital.pool.token0 === capital.token ? 1 / ratio : ratio;
}
