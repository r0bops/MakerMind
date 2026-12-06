// The assets the desk can run. Each names the live pool its candles come from and where the same
// asset trades on every venue's mainnet.
export const ASSETS = {
  nvda: {
    id: 'nvda', symbol: 'NVDA', pair: 'mNVDA / mUSD', name: 'NVDA stock token', chart: 'NVDA stock-token price, last two hours', digits: 2,
    note: 'Tokenized stock. Deep pools on Robinhood Chain and Ethereum; quoted on SaucerSwap.',
    candles: { network: 'robinhood', pool: '0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3', source: 'NVDA / USDG, Uniswap v3 on Robinhood Chain' },
    venues: {
      saucerswap: { kind: 'saucer-stock', token: '0.0.10839711', pool: 2795 },
      robinhood: { kind: 'gecko', network: 'robinhood', pool: '0xd4eb21209c4d6093f80b5b84f5c45cc093ea14a3', label: 'NVDA / USDG on Uniswap v3, Robinhood Chain' },
      uniswap: { kind: 'gecko', network: 'eth', pool: '0xa9a6651fba74df1aab94065ffaabe750d6ed835b94a9e28925ec79beec2d5f73', label: 'NVDAon / USDC on Uniswap v4, Ethereum mainnet' },
    },
  },
  eth: {
    id: 'eth', symbol: 'ETH', pair: 'WETH / USDC', name: 'Ether', chart: 'ETH price, last two hours', digits: 2,
    note: 'Deep concentrated-liquidity pools on all three venues.',
    candles: { network: 'eth', pool: '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640', source: 'WETH / USDC 0.05%, Uniswap v3 on Ethereum' },
    venues: {
      saucerswap: { kind: 'saucer-pool', token: '0.0.9770617', quoteToken: '0.0.456858', pool: 42, contract: '0.0.9774523', address: '0x335b3a8aaaecd63019091187dc8d99574f6552d0', fee: 1500, label: 'USDC / WETH on SaucerSwap V2, Hedera mainnet' },
      robinhood: { kind: 'gecko', network: 'robinhood', pool: '0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca', symbol: 'WETH', label: 'USDG / WETH 0.01% on Uniswap v3, Robinhood Chain' },
      uniswap: { kind: 'gecko', network: 'eth', pool: '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640', symbol: 'WETH', label: 'WETH / USDC 0.05% on Uniswap v3, Ethereum mainnet' },
    },
  },
};
export const assetOf = (id) => ASSETS[id] ?? ASSETS.nvda;
