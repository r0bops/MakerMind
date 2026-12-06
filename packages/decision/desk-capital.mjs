// The test-dollar token new desks are funded with, and the message a wallet signs to ask for it.
// Kept free of the Hedera SDK so the browser can import it.
import capital from './fixtures/desk-capital-token.json' with { type: 'json' };

export const CAPITAL_TOKEN = Object.freeze(capital);
export const FAUCET_LIMITS = Object.freeze({ min: 1_000, max: 1_000_000, hbar: 5 });

export const faucetClaimMessage = (address, amount) =>
  ['MakerMind desk funding', 'Hedera testnet (296)', address.toLowerCase(), `${amount} ${capital.symbol}`].join('\n');
