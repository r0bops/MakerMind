import { Interface, isHexString } from 'ethers';
import { PRICE_SCALE, quotePerBaseScaled } from '../../decision/uniswap-math.mjs';

export const quoteNetworks = { saucerswap: 'hedera:mainnet', robinhood: 'eip155:4663', uniswap: 'eip155:1' };

export function saucerswapEthQuote(pair, venue) {
  if (pair.id !== venue.pool || pair.contractId !== venue.contract || pair.fee !== venue.fee ||
      pair.tokenA?.id !== venue.quoteToken || pair.tokenA.decimals !== 6 ||
      pair.tokenB?.id !== venue.token || pair.tokenB.decimals !== 8 ||
      !/^[1-9]\d*$/.test(pair.sqrtRatioX96) || BigInt(pair.sqrtRatioX96) >= (1n << 160n) ||
      !/^[1-9]\d*$/.test(pair.liquidity)) throw new Error('Invalid SaucerSwap ETH pool observation');
  const quoteUsd = Number(pair.tokenA.priceUsd);
  if (!Number.isFinite(quoteUsd) || quoteUsd <= 0) throw new Error('Missing USDC/USD conversion');
  const scaled = quotePerBaseScaled({ sqrtPriceX96: pair.sqrtRatioX96,
    quoteDecimals: pair.tokenA.decimals, baseDecimals: pair.tokenB.decimals });
  const quotePerEth = Number(scaled) / Number(PRICE_SCALE);
  const price = quotePerEth * quoteUsd;
  if (!Number.isFinite(price) || price <= 0) throw new Error('Invalid ETH pool price');
  const knownBalances = [pair.amountA, pair.amountB].every(amount => typeof amount === 'string' && /^\d+$/.test(amount));
  const liquidity = knownBalances ? Number(pair.amountA) / 1e6 * quoteUsd + Number(pair.amountB) / 1e8 * price : null;
  return { price, quotePerEth, quoteUsd, liquidity: Number.isFinite(liquidity) ? liquidity : null,
    contract: pair.contractId, sqrtRatioX96: pair.sqrtRatioX96 };
}

const poolAbi = new Interface(['function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function fee() view returns(uint24)', 'function token0() view returns(address)', 'function token1() view returns(address)',
  'function liquidity() view returns(uint128)', 'function balanceOf(address) view returns(uint256)']);

export async function readSaucerswapEthQuote(pair, venue, rpc, now = Date.now()) {
  const [chain, head] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])]);
  const observed = Number(BigInt(head.timestamp)) * 1000;
  if (BigInt(chain) !== 295n || !isHexString(head.hash, 32) || !/^0x[0-9a-f]+$/i.test(head.number) ||
      !Number.isSafeInteger(observed) || observed > now + 5000 || now - observed > 180000) throw new Error('Missing a current Hedera mainnet block');
  async function call(address, method, args = []) {
    const value = await rpc('eth_call', [{ to: address, data: poolAbi.encodeFunctionData(method, args) }, head.number]);
    return poolAbi.decodeFunctionResult(method, value)[0];
  }
  const [ratio, fee, a, b, liquidity] = await Promise.all(['slot0', 'fee', 'token0', 'token1', 'liquidity'].map(m => call(venue.address, m)));
  if ('0.0.' + BigInt(a) !== venue.quoteToken || '0.0.' + BigInt(b) !== venue.token || Number(fee) !== venue.fee) throw new Error('Mainnet pool tokens or fee do not match');
  const [amountA, amountB, pinned] = await Promise.all([
    call(a, 'balanceOf', [venue.address]), call(b, 'balanceOf', [venue.address]), rpc('eth_getBlockByNumber', [head.number, false]),
  ]);
  if (pinned?.hash !== head.hash) throw new Error('Mainnet pool observation block changed');
  const quote = saucerswapEthQuote({ ...pair, sqrtRatioX96: String(ratio), amountA: String(amountA), amountB: String(amountB), liquidity: String(liquidity) }, venue);
  return { ...quote, observedAt: new Date(observed).toISOString(), block: String(BigInt(head.number)), blockHash: head.hash,
    priceSource: 'Hedera mainnet pool slot0', conversionSource: 'SaucerSwap API USDC/USD' };
}

export function compareVenueQuotes(raw) {
  const quotes = Object.values(raw).filter(q => Number.isFinite(q.price) && q.price > 0).map(quote => {
    const thin = !quote.quoted && (quote.volume24h === 0 || quote.liquidity == null || quote.liquidity < 1000);
    return { ...quote, thin, stale: Boolean(quote.stale || thin) };
  });
  const reference = quotes.reduce((best, quote) => !quote.stale && (!best || (quote.liquidity ?? 0) > (best.liquidity ?? 0)) ? quote : best, null);
  return Object.fromEntries(quotes.map(quote => {
    const gap = reference ? quote.price / reference.price - 1 : null;
    return [quote.id, { ...quote, gap, reference: quote.id === reference?.id, inSync: !quote.stale && gap != null && Math.abs(gap) <= 0.01 }];
  }));
}
