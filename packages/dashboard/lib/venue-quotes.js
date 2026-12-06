import { Interface, isHexString } from 'ethers';
import { PRICE_SCALE, basePerQuoteScaled, quotePerBaseScaled } from '../../decision/uniswap-math.mjs';

export const quoteNetworks = { saucerswap: 'hedera:mainnet', robinhood: 'eip155:4663', uniswap: 'eip155:1' };

// Convert the pool ratio and the indexed stablecoin/USD price to eight USD decimals.
function usdBaseUnits(ratio, conversion) {
  const decimal = String(conversion);
  if (!/^\d+(?:\.\d+)?$/.test(decimal)) throw new Error('Invalid stablecoin/USD conversion');
  const [whole, fraction = ''] = decimal.split('.');
  return String(ratio * BigInt(whole + fraction) * 100_000_000n / (PRICE_SCALE * 10n ** BigInt(fraction.length)));
}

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
  return { price, priceBaseUnits: usdBaseUnits(scaled, pair.tokenA.priceUsd), quotePerEth, quoteUsd, liquidity: Number.isFinite(liquidity) ? liquidity : null,
    contract: pair.contractId, sqrtRatioX96: pair.sqrtRatioX96 };
}

const poolAbi = new Interface(['function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function fee() view returns(uint24)', 'function token0() view returns(address)', 'function token1() view returns(address)',
  'function factory() view returns(address)', 'function getPool(address,address,uint24) view returns(address)',
  'function decimals() view returns(uint8)', 'function liquidity() view returns(uint128)', 'function balanceOf(address) view returns(uint256)']);

async function readPoolState(pool, chainId, rpc, now, factory) {
  const [chain, head] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['latest', false])]);
  const observed = Number(BigInt(head.timestamp)) * 1000;
  if (BigInt(chain) !== BigInt(chainId) || !isHexString(head.hash, 32) || !/^0x[0-9a-f]+$/i.test(head.number) ||
      !Number.isSafeInteger(observed) || observed > now + 5000 || now - observed > 180000) throw new Error('Missing a current mainnet block for chain ' + chainId);
  async function call(address, method, args = []) {
    const value = await rpc('eth_call', [{ to: address, data: poolAbi.encodeFunctionData(method, args) }, head.number]);
    return poolAbi.decodeFunctionResult(method, value)[0];
  }
  const [ratio, fee, a, b, liquidity] = await Promise.all(['slot0', 'fee', 'token0', 'token1', 'liquidity'].map(m => call(pool, m)));
  if (ratio <= 0n || liquidity <= 0n) throw new Error('Empty mainnet pool');
  const [amountA, amountB] = await Promise.all([call(a, 'balanceOf', [pool]), call(b, 'balanceOf', [pool])]);
  let decimals;
  if (factory) {
    const [registeredPool, registeredFactory, da, db] = await Promise.all([
      call(factory, 'getPool', [a, b, fee]), call(pool, 'factory'), call(a, 'decimals'), call(b, 'decimals'),
    ]);
    if (registeredPool.toLowerCase() !== pool || registeredFactory.toLowerCase() !== factory) throw new Error('Unregistered mainnet pool');
    decimals = [Number(da), Number(db)];
  }
  const pinned = await rpc('eth_getBlockByNumber', [head.number, false]);
  if (pinned?.hash !== head.hash) throw new Error('Mainnet pool observation block changed');
  const asOf = { observedAt: new Date(observed).toISOString(), block: String(BigInt(head.number)), blockHash: head.hash };
  return { ratio, fee, a: a.toLowerCase(), b: b.toLowerCase(), liquidity, amountA, amountB, decimals, asOf };
}

export async function readSaucerswapEthQuote(pair, venue, rpc, now = Date.now()) {
  const { ratio, fee, a, b, liquidity, amountA, amountB, asOf } = await readPoolState(venue.address, 295, rpc, now);
  if ('0.0.' + BigInt(a) !== venue.quoteToken || '0.0.' + BigInt(b) !== venue.token || Number(fee) !== venue.fee) throw new Error('Mainnet pool tokens or fee do not match');
  const quote = saucerswapEthQuote({ ...pair, sqrtRatioX96: String(ratio), amountA: String(amountA), amountB: String(amountB), liquidity: String(liquidity) }, venue);
  return { ...quote, ...asOf,
    priceSource: 'Hedera mainnet pool slot0', conversionSource: 'SaucerSwap API USDC/USD' };
}

export async function readUniswapEthQuote(indexed, venue, rpc, now = Date.now()) {
  const { attributes, relationships } = indexed;
  const base = relationships?.base_token?.data?.id, quote = relationships?.quote_token?.data?.id;
  const tokenId = venue.network + '_' + venue.token, stableId = venue.network + '_' + venue.quoteToken;
  if (indexed.id !== venue.network + '_' + venue.pool || attributes?.address?.toLowerCase() !== venue.pool ||
      !((base === tokenId && quote === stableId) || (base === stableId && quote === tokenId))) throw new Error('Unexpected indexed ETH pair');
  const conversion = base === stableId ? attributes.base_token_price_usd : attributes.quote_token_price_usd;
  const quoteUsd = Number(conversion);
  if (!Number.isFinite(quoteUsd) || quoteUsd <= 0) throw new Error('Missing stablecoin/USD conversion');
  const { ratio, fee, a, b, amountA, amountB, decimals, asOf } = await readPoolState(venue.pool, venue.chainId, rpc, now, venue.factory);
  const ethFirst = a === venue.token;
  if ((ethFirst ? b !== venue.quoteToken : a !== venue.quoteToken || b !== venue.token) || Number(fee) !== venue.fee ||
      decimals[ethFirst ? 0 : 1] !== 18 || decimals[ethFirst ? 1 : 0] !== 6) throw new Error('Unexpected ETH pool tokens, fee or decimals');
  const scale = ethFirst ? basePerQuoteScaled : quotePerBaseScaled;
  const scaled = scale({ sqrtPriceX96: ratio, quoteDecimals: decimals[0], baseDecimals: decimals[1] });
  const quotePerEth = Number(scaled) / Number(PRICE_SCALE);
  const price = quotePerEth * quoteUsd;
  if (!Number.isFinite(price) || price <= 0) throw new Error('Invalid ETH pool mark');
  const stable = Number(ethFirst ? amountB : amountA) / 1e6, eth = Number(ethFirst ? amountA : amountB) / 1e18;
  const volume = attributes.volume_usd?.h24, volume24h = volume == null ? null : Number(volume);
  return { ...asOf, price, priceBaseUnits: usdBaseUnits(scaled, conversion), quotePerEth, quoteUsd, liquidity: stable * quoteUsd + eth * price,
    volume24h: Number.isFinite(volume24h) && volume24h >= 0 ? volume24h : null, contract: venue.pool,
    sqrtRatioX96: String(ratio), priceSource: 'Uniswap v3 pool slot0', conversionSource: 'GeckoTerminal ' + venue.quoteSymbol + '/USD' };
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
