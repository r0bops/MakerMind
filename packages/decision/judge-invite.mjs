export const judgeClaimMessage = (digest, address) =>
  ['MakerMind judge funding wallet', 'Hedera testnet (296)', digest, address.toLowerCase()].join('\n');

export const starter = { hbar: 25, tokens: 5 };
