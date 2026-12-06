// Read-only price discovery for a separate WHBAR / Circle testnet USDC position.
import { Interface, solidityPacked } from 'ethers';
import { call, hexAddress } from './testnet-market-replay.mjs';
import { VERIFIED_MARKET } from './hedera-market.mjs';

const abi = new Interface([
  'function getPair(address,address) view returns(address)',
  'function getPool(address,address,uint24) view returns(address)',
  'function getAmountsOut(uint256,address[]) view returns(uint256[])',
  'function quoteExactInput(bytes,uint256) returns(uint256,uint160[],uint32[],uint256)',
  'function getReserves() view returns(uint112,uint112,uint32)',
  'function decimals() view returns(uint8)',
  'function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function liquidity() view returns(uint128)',
  'function token0() view returns(address)',
  'function token1() view returns(address)',
  'function fee() view returns(uint24)',
]);

export async function checkWhbarReference(block, readCall = call) {
  const ids = { whbar: '0.0.15058', usdc: '0.0.429274', v1Factory: '0.0.9959', v1Router: '0.0.19264',
    v2Factory: '0.0.1197038', v2Quoter: '0.0.1390002' };
  const [whbar, usdc] = [hexAddress(ids.whbar), hexAddress(ids.usdc)];
  const read = (to, method, args = []) => readCall(to, abi, method, args, {}, block.number);
  const fee = 1500;
  const [[v1], [v2], [baseDecimals], [quoteDecimals]] = await Promise.all([
    read(hexAddress(ids.v1Factory), 'getPair', [whbar, usdc]),
    read(hexAddress(ids.v2Factory), 'getPool', [whbar, usdc, fee]),
    read(whbar, 'decimals'), read(usdc, 'decimals'),
  ]);
  if (v1.toLowerCase() !== '0xf25a66c45c9bc839127ef51fb157180afccde45f' ||
      v2.toLowerCase() !== '0x80a50f005517ff37550a9315fd8cd790b2bd1860' || baseDecimals !== 8n || quoteDecimals !== 6n) {
    throw new Error('WHBAR/USDC pool identity or token decimals changed');
  }
  const [[token0], [token1], [v2Token0], [v2Token1], [v2Fee], reserves, [liquidity], [sqrtPriceX96]] = await Promise.all([
    read(v1, 'token0'), read(v1, 'token1'), read(v2, 'token0'), read(v2, 'token1'), read(v2, 'fee'), read(v1, 'getReserves'), read(v2, 'liquidity'), read(v2, 'slot0'),
  ]);
  if (token0.toLowerCase() !== whbar || token1.toLowerCase() !== usdc || v2Token0 !== token0 || v2Token1 !== token1 || v2Fee !== BigInt(fee) || liquidity === 0n || sqrtPriceX96 === 0n) {
    throw new Error('Unexpected WHBAR/USDC reference orientation, fee or liquidity');
  }
  const requests = [
    { tokenIn: whbar, tokenOut: usdc, amounts: [100_000_000n, 1_000_000_000n] },
    { tokenIn: usdc, tokenOut: whbar, amounts: [50_000n, 500_000n] },
  ];
  const sizes = await Promise.all(requests.flatMap(({ tokenIn, tokenOut, amounts }) => amounts.map(async amount => {
    const path = solidityPacked(['address', 'uint24', 'address'], [tokenIn, fee, tokenOut]);
    const [v1Result, v2Result] = await Promise.allSettled([
      read(hexAddress(ids.v1Router), 'getAmountsOut', [amount, [tokenIn, tokenOut]]),
      read(hexAddress(ids.v2Quoter), 'quoteExactInput', [path, amount]),
    ]);
    const [route] = v1Result.status === 'fulfilled' ? v1Result.value : [];
    const ref = route?.length === 2 && route[0] === amount && route[1] > 0n ? route[1] : null;
    const quoted = v2Result.status === 'fulfilled' ? v2Result.value[0] : null;
    const result = { tokenIn, tokenOut, amountInRaw: String(amount), v1AmountOutRaw: ref?.toString() ?? null,
      v2AmountOutRaw: quoted?.toString() ?? null };
    if (!ref || !quoted || quoted <= 0n) {
      const reason = [v1Result, v2Result].find(row => row.status === 'rejected')?.reason?.message;
      return { ...result, status: 'UNAVAILABLE', reason: reason?.includes('TOKEN_NOT_ASSOCIATED_TO_ACCOUNT')
        ? 'TOKEN_NOT_ASSOCIATED_TO_ACCOUNT' : 'Either venue failed to return a positive size quote' };
    }
    const delta = (ref > quoted ? ref - quoted : quoted - ref) * 10_000n;
    const squared = sqrtPriceX96 ** 2n;
    const q192 = 1n << 192n;
    const spotNumerator = amount * (tokenIn === whbar ? squared : q192);
    const quotedNumerator = quoted * (tokenIn === whbar ? q192 : squared);
    const shortfall = spotNumerator > quotedNumerator ? (spotNumerator - quotedNumerator) * 10_000n : 0n;
    return { ...result, v2ShortfallFromSpotBps: String(shortfall / spotNumerator),
      withinQuoteImpactLimit: shortfall <= spotNumerator * BigInt(VERIFIED_MARKET.policy.maxQuoteImpactBps),
      status: delta <= ref * BigInt(VERIFIED_MARKET.policy.maxDivergenceBps) ? 'WITHIN_BAND' : 'DIVERGENT',
      divergenceBps: String(delta / ref) };
  })));
  return { scope: 'Separate candidate for owner review', block: String(BigInt(block.number)), blockHash: block.hash,
    observedAt: new Date(Number(BigInt(block.timestamp)) * 1000).toISOString(), ids, v1, v2, fee, whbarDecimals: 8, usdcDecimals: 6,
    v1Reserves: { whbarRaw: String(reserves[0]), usdcRaw: String(reserves[1]), lastUpdateSeconds: Number(reserves[2]) },
    v2ActiveLiquidity: String(liquidity), v2SqrtPriceX96: String(sqrtPriceX96),
    maxQuoteImpactBps: VERIFIED_MARKET.policy.maxQuoteImpactBps, maxDivergenceBps: VERIFIED_MARKET.policy.maxDivergenceBps, sizes,
    executionEligible: false, reason: 'Different assets from funded position #530. Owner-approved custody, reference and mandate are required.',
    sources: ['https://docs.saucerswap.finance/developers/contracts', 'https://developers.circle.com/stablecoins/usdc-contract-addresses'] };
}
