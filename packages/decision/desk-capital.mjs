// The test-dollar token new desks are funded with, and the message a wallet signs to ask for it.
// Kept free of the Hedera SDK so the browser can import it.
import capital from './fixtures/desk-capital-token.json' with { type: 'json' };

export const CAPITAL_TOKEN = Object.freeze(capital);
// Opening a position costs the wallet about 6 test HBAR in fees; each later change costs 2 to 4.
export const FAUCET_LIMITS = Object.freeze({ min: 1_000, max: 1_000_000, hbar: 25 });
export const hederaAddress = (id) => `0x${BigInt(id.split('.')[2]).toString(16).padStart(40, '0')}`;

// `assetValue` is the part of the Hedera capital, in whole mUSD, that arrives as the asset token so the wallet can open a balanced
// SaucerSwap position. `sepoliaValue` is the part of the capital delivered on Ethereum Sepolia instead, half of it as the asset.
// `robinhoodValue` is the part delivered on Robinhood Chain testnet, half of it as the asset.
export const faucetClaimMessage = (address, amount, assetValue = 0, sepoliaValue = 0, robinhoodValue = 0) =>
  ['MakerMind desk funding', 'Hedera testnet (296)', address.toLowerCase(), `${amount} ${capital.symbol}`,
    ...(assetValue ? [`${assetValue} of it as ${capital.asset.symbol}`] : []),
    ...(sepoliaValue ? [`${sepoliaValue} of it on Ethereum Sepolia`] : []),
    ...(robinhoodValue ? [`${robinhoodValue} of it on Robinhood Chain testnet`] : [])].join('\n');

/** mUSD per one asset token, from the pool's current square-root price. */
export function poolPrice(sqrtPriceX96) {
  const ratio = (Number(sqrtPriceX96) / 2 ** 96) ** 2; // token1 per token0, both with the same decimals
  return capital.pool.token0 === capital.token ? 1 / ratio : ratio;
}

/** mUSD per one asset token on the Sepolia pool. */
export function sepoliaPoolPrice(sqrtPriceX96) {
  const ratio = (Number(sqrtPriceX96) / 2 ** 96) ** 2;
  return capital.sepolia.token1 === capital.sepolia.usd ? ratio : 1 / ratio;
}
