import { scoreFundedReduction, reductionFeeBudget } from '../../hedera-decision-score.mjs';
import { Interface } from 'ethers';
import { buildDecisionSnapshot } from '../../decision-snapshot.mjs';
import { executionCalldata } from '../../desk-recovery.mjs';
import { hederaAddress, VERIFIED_MARKET } from '../../hedera-market.mjs';
import { parsePrice, sqrtPriceFor } from '../../pool-price.mjs';

const market = VERIFIED_MARKET;
// Use the current clock so the integration tests exercise the same freshness
// gate as the live operator. Every value remains relative to this instant.
export const decisionAt = Math.floor(Date.now() / 1000);
const hash = `0x${'1'.repeat(64)}`;
const blockHash = `0x${'2'.repeat(64)}`;
const tradeHash = `0x${'3'.repeat(64)}`;
const decisionBlock = { number: '1100', hash: blockHash, timestamp: String(decisionAt - 10) };
const sqrtPriceX96 = sqrtPriceFor(parsePrice('0.97827423'), true);
const base = hederaAddress(market.base.id);
const quoteToken = hederaAddress(market.quote.id);
const swapAbi = new Interface([
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
]);
export const snapshotFixture = {
  market, decisionAt, decisionBlock, owner: market.vault.owner, vault: market.vault.id,
  terms: { serial: '530', liquidity: '1000000', amount0Min: '1', amount1Min: '1', nonce: '8', deadline: decisionAt + 600 },
  candidate: {
    id: 'reduce-50bps', label: 'Reduce the recorded position by the exact liquidity',
    calldata: executionCalldata({ terms: { serial: '530', liquidity: '1000000', amount0Min: '1', amount1Min: '1',
      nonce: '8', deadline: decisionAt + 600 } }),
  },
  coordination: { analyst: '0.0.11720934', analystInbound: '0.0.11720938', risk: '0.0.11720937',
    riskInbound: '0.0.11720939', topic: '0.0.11720942', requestSequence: 1, confirmedSequence: 2 },
};

export function evidenceSnapshot({ config = market, decisionId = null, reference = {}, quote = {}, feeExchangeRate = null, now = decisionAt } = {}) {
  const { data, topics } = swapAbi.encodeEventLog('Swap', [
    market.trader.wallet, market.trader.wallet, 500000n, -487391n, sqrtPriceX96, 865229109n, -220n,
  ]);
  const log = { index: 3, address: market.venue.poolAddress, topics, data, transaction_hash: hash,
    block_number: '1000', block_hash: tradeHash, timestamp: `${decisionAt - 100}.000000000` };
  const receipt = { hash, result: 'SUCCESS', block_number: '1000', block_hash: tradeHash,
    timestamp: `${decisionAt - 100}.000000000`, to: market.venue.routerAddress, contract_id: market.venue.router,
    from: market.trader.wallet, logs: [log] };
  return buildDecisionSnapshot({
    decisionId, owner: market.vault.owner, vault: market.vault.id, market: config, receipt, poolLog: log,
    pool: { source: 'hedera-rpc', block: decisionBlock, token0: base, token1: quoteToken, fee: 3000,
      sqrtPriceX96: sqrtPriceX96.toString(), tick: -220, liquidity: '865229109' },
    custody: { vault: market.vault.id, serial: '530', token0: base, token1: quoteToken, fee: 3000,
      lower: -660, upper: 180, liquidity: '226231396', asOf: decisionBlock },
    quote: { source: 'saucerswap-v2-quote', block: decisionBlock.number, observedAt: decisionAt,
      snapshot: `${blockHash}:500000`, sizeBaseUnits: '500000', amountIn: '500000', amountOut: '487391',
      minimumOut: '482517', tokenIn: base, tokenOut: quoteToken, fee: 3000, recipient: market.trader.wallet,
      deadline: decisionAt + 120, priceBaseUnits: '97478200', ...quote },
    reference: { source: config.reference.source, kind: config.reference.kind, priceBaseUnits: '99985000',
      observedAt: decisionAt, observationKind: 'provider-timestamp', snapshot: 'kraken:USDCUSD:test', ...reference },
    decisionBlock, now, feeExchangeRate,
  });
}

// Give the funded Risk Officer fixture reproducible prices, liquidity and a current fee valuation.
export function scoredFixture(config, reference = {}) {
  const snapshot = evidenceSnapshot({ config, feeExchangeRate: {
    cent_equivalent: 1, hbar_equivalent: 1000000, expiration_time: decisionAt + 120,
  }, reference: { kind: config.reference.kind, source: config.reference.source, priceBaseUnits: '96000000', ...reference } });
  const { input, output } = scoreFundedReduction({ liquidity: BigInt(snapshotFixture.terms.liquidity),
    pool: snapshot.pool, custody: snapshot.custody, reference: snapshot.reference,
    feeBudget: reductionFeeBudget(config, snapshot.feeExchangeRate, decisionAt) });
  const candidate = { ...snapshotFixture.candidate, score: output.versusHold, versusHold: output.versusHold,
    eligible: BigInt(output.versusHold) > 0n, scoreInput: input, scoreOutput: output };
  return { snapshot, candidate };
}
