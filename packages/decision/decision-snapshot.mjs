// One durable, block-pinned decision snapshot for the live Hedera path.
//
// A swap receipt proves the trigger. A verified pool log binds it to the
// allowlisted pool, assets and transaction hash. The pool state, vault custody
// and the executable quote are all read at one declared decision block. The
// independent reference has its own observation time and the resulting digest
// is stable for the same evidence.
import { Interface, toQuantity } from 'ethers';
import { hederaAddress, marketDigest, validateMarketConfig, VERIFIED_MARKET } from './hedera-market.mjs';
import { formatPrice, priceForSqrt } from './pool-price.mjs';
import { validatePriceMark } from './price-mark.mjs';
import { sha256 } from './trail.mjs';
import { formatRaw, positionAmountsAt } from './uniswap-math.mjs';

const HASH = /^0x[\da-f]{64}$/i;
const ADDRESS = /^0x[\da-f]{40}$/i;
const ACCOUNT = /^0\.0\.\d+$/;
const DECISION_ID = /^desk:[a-f0-9]{64}$/;
const PRICE_DECIMALS = 8;
const BPS = 10_000n;

const SWAP_ABI = new Interface([
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
]);
const ROUTER_ABI = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);
export const SWAP_TOPIC = SWAP_ABI.getEvent('Swap').topicHash;

const same = (left, right) => typeof left === 'string' && typeof right === 'string' &&
  left.toLowerCase() === right.toLowerCase();
const bigint = (value, name) => {
  try { return BigInt(value); } catch { throw new Error(`${name} is not an integer`); }
};
const timestampSeconds = (value, name) => {
  const text = String(value ?? '');
  if (/^\d+(?:\.\d+)?$/.test(text)) return BigInt(text.split('.')[0]);
  if (Number.isFinite(Number(text))) return BigInt(Math.floor(Number(text) / 1000));
  throw new Error(`${name} is not a Hedera timestamp`);
};
const unixSeconds = (value, name) => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const number = Number(value);
    if (Number.isSafeInteger(number) && number > 0) return number;
  }
  if (typeof value === 'string') {
    const millis = Date.parse(value);
    if (Number.isFinite(millis)) return Math.floor(millis / 1000);
  }
  throw new Error(`${name} is not a unix timestamp`);
};
const normalizeBlock = (block, name) => {
  if (!block) return null;
  if (typeof block === 'object') {
    const number = block.number ?? block.block ?? null;
    return {
      number: number == null ? null : bigint(number, `${name}.number`).toString(),
      hash: block.hash ?? block.blockHash ?? null,
      timestamp: block.timestamp == null ? null : bigint(block.timestamp, `${name}.timestamp`).toString(),
    };
  }
  return { number: bigint(block, name).toString(), hash: null, timestamp: null };
};
const iso = (seconds) => seconds == null ? null : new Date(Number(seconds) * 1000).toISOString();

export function readSwapEvidence({ receipt, poolLog, market = VERIFIED_MARKET } = {}) {
  validateMarketConfig(market);
  if (!receipt || receipt.result !== 'SUCCESS' || !HASH.test(receipt.hash ?? '')) {
    throw new Error('A successful Hedera swap receipt with a transaction hash is required');
  }
  if (!poolLog || !Array.isArray(poolLog.topics)) {
    throw new Error('A verified pool log is required');
  }
  const logTransaction = poolLog.transaction_hash ?? receipt.hash;
  const logBlockNumber = poolLog.block_number ?? receipt.block_number;
  const logBlockHash = poolLog.block_hash ?? receipt.block_hash;
  if (!HASH.test(logTransaction) || logTransaction.toLowerCase() !== receipt.hash.toLowerCase()) {
    throw new Error('The pool log belongs to a different transaction');
  }
  if (String(logBlockNumber ?? '') !== String(receipt.block_number ?? '') ||
      (logBlockHash && receipt.block_hash && logBlockHash !== receipt.block_hash)) {
    throw new Error('The pool log and receipt disagree on the trigger block');
  }
  if (!same(poolLog.address, market.venue.poolAddress) || poolLog.topics[0] !== SWAP_TOPIC) {
    throw new Error('The log is not a Swap event from the verified pool');
  }
  const exact = (receipt.logs ?? []).find((log) => log.index === poolLog.index &&
    same(log.address, poolLog.address) && log.data === poolLog.data &&
    Array.isArray(log.topics) && log.topics.join() === poolLog.topics.join());
  if (!exact) throw new Error('The pool log is not present in the verified receipt');
  const event = SWAP_ABI.parseLog(poolLog);
  if (!event || event.name !== 'Swap') throw new Error('The pool log cannot be decoded as a Swap');
  const { sender, recipient, amount0, amount1, sqrtPriceX96, liquidity, tick } = event.args;
  if (amount0 === 0n || amount1 === 0n || (amount0 > 0n) === (amount1 > 0n)) {
    throw new Error('The swap must exchange both assets in opposite directions');
  }
  if (sqrtPriceX96 <= 0n) throw new Error('The swap log has no usable pool price');
  const firstIn = market.baseIsToken0 ? amount0 > 0n : amount1 > 0n;
  const inputIndex = firstIn ? 0 : 1;
  const amounts = [amount0, amount1];
  const assets = [market.base, market.quote];
  const inputAmount = amounts[inputIndex];
  const outputAmount = -amounts[1 - inputIndex];
  if (inputAmount <= 0n || outputAmount <= 0n) throw new Error('The swap amounts have an invalid direction');
  const rawPrice = priceForSqrt(sqrtPriceX96, market.baseIsToken0);
  const humanPrice = rawPrice * 10n ** BigInt(market.base.decimals) / 10n ** BigInt(market.quote.decimals);
  return {
    source: 'hedera-mirror:contracts/results',
    hash: receipt.hash,
    contractId: receipt.contract_id ?? null,
    contractAddress: receipt.to ?? null,
    sender: sender.toLowerCase(),
    recipient: recipient.toLowerCase(),
    pool: market.venue.pool,
    poolAddress: market.venue.poolAddress,
    block: {
      number: String(bigint(receipt.block_number, 'receipt.block_number')),
      hash: receipt.block_hash ?? poolLog.block_hash ?? null,
      timestamp: timestampSeconds(receipt.timestamp, 'receipt.timestamp').toString(),
      at: iso(timestampSeconds(receipt.timestamp, 'receipt.timestamp')),
    },
    log: { index: poolLog.index, topics: [...poolLog.topics], data: poolLog.data },
    amount0: amount0.toString(), amount1: amount1.toString(),
    input: { token: assets[inputIndex].id, symbol: assets[inputIndex].symbol, decimals: assets[inputIndex].decimals,
      amount: inputAmount.toString(), formatted: formatRaw(inputAmount, assets[inputIndex].decimals) },
    output: { token: assets[1 - inputIndex].id, symbol: assets[1 - inputIndex].symbol, decimals: assets[1 - inputIndex].decimals,
      amount: outputAmount.toString(), formatted: formatRaw(outputAmount, assets[1 - inputIndex].decimals) },
    sqrtPriceX96: sqrtPriceX96.toString(), tick: Number(tick), liquidity: liquidity.toString(),
    priceBaseUnits: humanPrice.toString(), price: formatPrice(humanPrice),
  };
}

export function verifyPoolState({ pool, market = VERIFIED_MARKET, decisionBlock } = {}) {
  if (!pool) throw new Error('A pool state read is required');
  const normalized = normalizeBlock(pool.block ?? decisionBlock, 'pool.block');
  if (!normalized?.number || !normalized?.hash || normalized?.timestamp == null) {
    throw new Error('The pool state must be pinned to a complete block');
  }
  if (decisionBlock && (normalized.number !== decisionBlock.number || normalized.hash !== decisionBlock.hash)) {
    throw new Error('The pool state block does not match the declared decision block');
  }
  if (!same(pool.token0, market.baseIsToken0 ? hederaAddress(market.base.id) : hederaAddress(market.quote.id)) ||
      !same(pool.token1, market.baseIsToken0 ? hederaAddress(market.quote.id) : hederaAddress(market.base.id)) ||
      Number(pool.fee) !== market.venue.fee) {
    throw new Error('The pool state does not match the verified token and fee identities');
  }
  const sqrt = bigint(pool.sqrtPriceX96, 'pool.sqrtPriceX96');
  if (sqrt <= 0n) throw new Error('The pool state has no usable price');
  const rawPrice = priceForSqrt(sqrt, market.baseIsToken0);
  const humanPrice = rawPrice * 10n ** BigInt(market.base.decimals) / 10n ** BigInt(market.quote.decimals);
  return {
    source: pool.source ?? 'hedera-rpc',
    id: market.venue.pool,
    block: normalized,
    token0: pool.token0, token1: pool.token1, fee: Number(pool.fee),
    sqrtPriceX96: sqrt.toString(), tick: Number(pool.tick), liquidity: bigint(pool.liquidity, 'pool.liquidity').toString(),
    priceBaseUnits: humanPrice.toString(), price: formatPrice(humanPrice),
  };
}

export function verifyCustody({ custody, market = VERIFIED_MARKET, vault, decisionBlock, pool } = {}) {
  if (!custody) throw new Error('A vault custody read is required');
  const asOf = normalizeBlock(custody.asOf, 'custody.asOf');
  if (!asOf?.number || asOf?.timestamp == null) throw new Error('The custody read must have its own block and timestamp');
  if (decisionBlock && asOf.number !== decisionBlock.number) throw new Error('The custody read is not from the decision block');
  const vaultAddress = hederaAddress(vault);
  if (!ACCOUNT.test(String(vault)) ||
      (!same(custody.vault, vaultAddress) && custody.vault !== vault)) {
    throw new Error('The custody read does not name the verified vault');
  }
  if (!/^\d+$/.test(String(custody.serial)) || BigInt(custody.serial) <= 0n) throw new Error('A funded NFT serial is required');
  if (bigint(custody.liquidity, 'custody.liquidity') <= 0n) throw new Error('The funded position has no liquidity');
  if (!same(custody.token0, pool.token0) || !same(custody.token1, pool.token1) || Number(custody.fee) !== market.venue.fee) {
    throw new Error('The funded position does not match the verified pool');
  }
  const lower = Number(custody.lower);
  const upper = Number(custody.upper);
  if (!Number.isSafeInteger(lower) || !Number.isSafeInteger(upper) || lower >= upper) {
    throw new Error('The funded position has invalid tick bounds');
  }
  const amounts = positionAmountsAt(BigInt(custody.liquidity), BigInt(pool.sqrtPriceX96), lower, upper, { currentTick: pool.tick });
  if (Array.isArray(custody.amounts) && custody.amounts.length === 2 &&
      custody.amounts.every((amount) => /^\d+$/.test(String(amount)))) {
    const expected = [amounts.amount0, amounts.amount1];
    const actual = custody.amounts.map((amount) => bigint(amount, 'custody.amounts'));
    if (expected.some((amount, index) => amount !== actual[index])) {
      throw new Error('The custody token amounts disagree with the pinned pool price');
    }
  }
  return {
    source: custody.source ?? 'hedera-rpc:position-manager',
    vault, serial: String(custody.serial),
    nft: custody.nft ?? market.venue.positionNft, manager: custody.manager ?? market.venue.positionManager,
    token0: custody.token0, token1: custody.token1, fee: Number(custody.fee),
    lower, upper, liquidity: bigint(custody.liquidity, 'custody.liquidity').toString(),
    inRange: Boolean(custody.inRange ?? amounts.inRange),
    amounts: [amounts.amount0.toString(), amounts.amount1.toString()],
    formattedAmounts: [formatRaw(amounts.amount0, market.base.decimals), formatRaw(amounts.amount1, market.quote.decimals)],
    asOf: { block: asOf.number, at: asOf.timestamp == null ? null : iso(asOf.timestamp) },
  };
}

export function verifyExecutableQuote({ quote, market = VERIFIED_MARKET, decisionBlock } = {}) {
  if (!quote || quote.source !== 'saucerswap-v2-quote') throw new Error('An executable SaucerSwap quote is required');
  const block = normalizeBlock(quote.block, 'quote.block');
  if (block && quote.blockHash && !block.hash) block.hash = quote.blockHash;
  if (!block?.number || decisionBlock && block.number !== decisionBlock.number) {
    throw new Error('The executable quote was not read at the decision block');
  }
  if (String(quote.sizeBaseUnits ?? quote.amountIn) !== market.quoteSizeBaseUnits) {
    throw new Error('The executable quote is for a different size');
  }
  if (!same(quote.tokenIn, hederaAddress(market.base.id)) || !same(quote.tokenOut, hederaAddress(market.quote.id)) ||
      Number(quote.fee) !== market.venue.fee || !same(quote.recipient, market.trader.wallet)) {
    throw new Error('The executable quote route does not match the verified market');
  }
  const amountOut = bigint(quote.amountOut, 'quote.amountOut');
  const minimumOut = bigint(quote.minimumOut, 'quote.minimumOut');
  if (amountOut <= 0n || minimumOut <= 0n || minimumOut > amountOut) throw new Error('The executable quote output is invalid');
  if (quote.calldata) {
    const decoded = ROUTER_ABI.parseTransaction({ data: quote.calldata });
    if (decoded?.name !== 'exactInputSingle' || !same(decoded.args[0].tokenIn, quote.tokenIn) ||
        !same(decoded.args[0].tokenOut, quote.tokenOut) || Number(decoded.args[0].fee) !== Number(quote.fee) ||
        !same(decoded.args[0].recipient, quote.recipient) ||
        bigint(decoded.args[0].deadline, 'quote.deadline') !== bigint(quote.deadline, 'quote.deadline') ||
        bigint(decoded.args[0].amountIn, 'quote.amountIn') !== bigint(quote.amountIn ?? quote.sizeBaseUnits, 'quote.amountIn') ||
        bigint(decoded.args[0].amountOutMinimum, 'quote.minimumOut') !== minimumOut) {
      throw new Error('The executable quote calldata does not match its terms');
    }
  }
  const price = bigint(quote.priceBaseUnits, 'quote.priceBaseUnits');
  const observedAt = unixSeconds(quote.observedAt, 'quote.observedAt');
  let fetchedAt = null;
  if (quote.fetchedAt != null) {
    fetchedAt = unixSeconds(quote.fetchedAt, 'quote.fetchedAt');
    if (fetchedAt < observedAt - 5) throw new Error('The quote fetch time is before its observation time');
  }
  return {
    source: quote.source, venue: quote.venue ?? 'SaucerSwap V2', router: quote.router ?? market.venue.router,
    routerAddress: quote.routerAddress ?? market.venue.routerAddress,
    pool: quote.pool ?? market.venue.pool, block, observedAt,
    ...(fetchedAt == null ? {} : { fetchedAt }),
    observationKind: quote.observationKind ?? 'provider-timestamp',
    snapshot: quote.snapshot ?? `${block.number}:${market.quoteSizeBaseUnits}`,
    sizeBaseUnits: market.quoteSizeBaseUnits, amountIn: bigint(quote.amountIn ?? market.quoteSizeBaseUnits, 'quote.amountIn').toString(),
    amountOut: amountOut.toString(), amountOutFormatted: formatRaw(amountOut, market.quote.decimals),
    minimumOut: minimumOut.toString(), minimumOutFormatted: formatRaw(minimumOut, market.quote.decimals),
    tokenIn: quote.tokenIn, tokenOut: quote.tokenOut, fee: Number(quote.fee), recipient: quote.recipient,
    deadline: Number(quote.deadline), priceBaseUnits: price.toString(), price: formatPrice(price),
    calldata: quote.calldata ?? null,
  };
}

export function buildDecisionSnapshot({
  decisionId, owner, vault, network = 'hedera:testnet', market = VERIFIED_MARKET,
  receipt, poolLog, pool, custody, quote, reference, decisionBlock, now = Math.floor(Date.now() / 1000),
  policy = market.policy, currentVault = null, feeExchangeRate = null,
} = {}) {
  validateMarketConfig(market);
  const blockers = [];
  const add = (code, detail = null) => blockers.push({ code, detail });
  const checks = [];
  const decisionTime = Number(now);
  if (!Number.isSafeInteger(decisionTime) || decisionTime <= 0) add('INVALID_TIME', 'A unix decision time is required');
  if (decisionId != null && !DECISION_ID.test(decisionId)) add('INVALID_DECISION_ID', 'The decision ID is not an owner-scoped desk ID');
  if (network !== market.network) add('NETWORK_MISMATCH', 'The decision network is not the verified network');
  if (owner !== market.vault.owner) add('OWNER_MISMATCH', 'The decision owner is not the verified vault owner');
  if (vault !== market.vault.id) add('VAULT_MISMATCH', 'The decision vault is not the verified vault');

  let trade = null;
  try {
    trade = readSwapEvidence({ receipt, poolLog, market });
    checks.push('SWAP_RECEIPT');
  } catch (error) {
    add('SWAP_RECEIPT', error.message);
  }
  if (!decisionBlock) add('BLOCK_MISMATCH', 'A declared decision block is required');
  const pinned = normalizeBlock(decisionBlock, 'decisionBlock');
  if (pinned && (!pinned.number || !pinned.hash || pinned.timestamp == null)) {
    add('BLOCK_MISMATCH', 'The decision block needs a number, hash and timestamp');
  }
  if (trade && pinned && bigint(trade.block.number, 'trade.block.number') > bigint(pinned.number, 'decisionBlock.number')) {
    add('BLOCK_MISMATCH', 'The trigger block is after the decision block');
  }

  let verifiedPool = null;
  try {
    verifiedPool = verifyPoolState({ pool, market, decisionBlock: pinned });
    checks.push('POOL_STATE');
  } catch (error) {
    add('POOL_STATE', error.message);
  }
  let verifiedCustody = null;
  try {
    verifiedCustody = verifyCustody({ custody, market, vault, decisionBlock: pinned, pool: verifiedPool ?? pool });
    checks.push('VAULT_CUSTODY');
  } catch (error) {
    add('CUSTODY_MISMATCH', error.message);
  }
  let verifiedQuote = null;
  try {
    verifiedQuote = verifyExecutableQuote({ quote, market, decisionBlock: pinned });
    checks.push('EXECUTABLE_QUOTE');
  } catch (error) {
    add('QUOTE_MISMATCH', error.message);
  }
  let verifiedReference = null;
  try {
    if (!reference?.source || !reference?.snapshot || reference?.priceBaseUnits == null) {
      throw new Error('An independent reference with a source, snapshot and observation time is required');
    }
    if (reference.source !== market.reference.source || (reference.kind ?? 'benchmark') !== market.reference.kind) {
      throw new Error('The observed reference differs from the configured market source or kind');
    }
    if (reference.source === verifiedQuote?.source) throw new Error('The reference must be independent of the executable quote');
    if (reference.observationKind !== 'provider-timestamp') throw new Error('A provider reference observation timestamp is required');
    const observedAt = unixSeconds(reference.observedAt, 'reference.observedAt');
    let fetchedAt = null;
    if (reference.fetchedAt != null) {
      fetchedAt = unixSeconds(reference.fetchedAt, 'reference.fetchedAt');
      if (fetchedAt < observedAt - 5) throw new Error('The reference fetch time is before its observation time');
    }
    verifiedReference = {
      source: reference.source, kind: reference.kind ?? 'benchmark', mapping: reference.mapping ?? null,
      decimals: PRICE_DECIMALS,
      priceBaseUnits: bigint(reference.priceBaseUnits, 'reference.priceBaseUnits').toString(),
      price: formatPrice(bigint(reference.priceBaseUnits, 'reference.priceBaseUnits')),
      observedAt, ...(fetchedAt == null ? {} : { fetchedAt }),
      observationKind: reference.observationKind,
      snapshot: reference.snapshot, url: reference.url ?? null,
    };
    checks.push('REFERENCE');
  } catch (error) {
    add('REFERENCE_MISMATCH', error.message);
  }

  let gate = null;
  let expiresAt = null;
  if (!blockers.length) {
    const mark = {
      source: 'saucerswap-v2-quote', decimals: PRICE_DECIMALS,
      observedAt: verifiedQuote.observedAt, snapshot: verifiedQuote.snapshot,
      priceBaseUnits: verifiedQuote.priceBaseUnits,
    };
    gate = validatePriceMark({ mark, reference: verifiedReference, decisionAt: decisionTime,
      policy: { source: mark.source, decimals: PRICE_DECIMALS,
        maxAgeSeconds: policy.maxReferenceAgeSeconds, maxDivergenceBps: policy.maxDivergenceBps } });
    if (!gate.valid) add(gate.reason ?? 'REFERENCE_INVALID', 'The quote and independent reference failed the price policy');
    else checks.push('PRICE_POLICY');

    if (verifiedQuote.observedAt != null && decisionTime - verifiedQuote.observedAt > policy.maxQuoteAgeSeconds) {
      add('QUOTE_AGE', 'The executable quote is older than the decision policy allows');
    }
    if (verifiedQuote.observedAt != null && verifiedQuote.observedAt > decisionTime + 5) {
      add('QUOTE_FUTURE', 'The executable quote observation is in the future');
    }
    if (verifiedReference && decisionTime - verifiedReference.observedAt > policy.maxReferenceAgeSeconds) {
      add('REFERENCE_AGE', 'The reference is older than the decision policy allows');
    }
    if (verifiedReference && verifiedReference.observedAt > decisionTime + 5) {
      add('REFERENCE_FUTURE', 'The reference observation is in the future');
    }
    if (pinned && decisionTime - Number(pinned.timestamp) > policy.maxDecisionBlockAgeSeconds) {
      add('BLOCK_AGE', 'The decision block is older than the policy allows');
    }
    if (pinned && Number(pinned.timestamp) - decisionTime > 15) {
      add('BLOCK_FUTURE', 'The decision block is in the future');
    }
    if (verifiedQuote && Number(verifiedQuote.deadline) <= decisionTime + policy.minSigningWindowSeconds) {
      add('QUOTE_EXPIRED', 'The executable quote expires inside the signing window');
    }
    if (verifiedQuote && verifiedPool && verifiedQuote.priceBaseUnits) {
      const expectedOut = BigInt(market.quoteSizeBaseUnits) * BigInt(verifiedPool.priceBaseUnits) *
        10n ** BigInt(market.quote.decimals) /
        (10n ** BigInt(PRICE_DECIMALS) * 10n ** BigInt(market.base.decimals));
      if (expectedOut > 0n) {
        const impact = (expectedOut - BigInt(verifiedQuote.amountOut)) * BPS / expectedOut;
        if (impact > BigInt(policy.maxQuoteImpactBps)) {
          add('QUOTE_IMPACT', `The executable quote impact ${impact} bps exceeds ${policy.maxQuoteImpactBps} bps`);
        }
      }
    }
    if (verifiedPool && BigInt(verifiedPool.liquidity) < BigInt(policy.minPoolLiquidity)) {
      add('POOL_DEPTH', 'The pool is below the minimum depth for this size');
    }
    const expiryCandidates = [];
    if (verifiedQuote) expiryCandidates.push(Number(verifiedQuote.deadline));
    if (verifiedQuote?.observedAt != null && policy.maxQuoteAgeSeconds != null) {
      expiryCandidates.push(Number(verifiedQuote.observedAt) + policy.maxQuoteAgeSeconds);
    }
    if (verifiedReference) expiryCandidates.push(verifiedReference.observedAt + policy.maxReferenceAgeSeconds);
    if (pinned) expiryCandidates.push(Number(pinned.timestamp) + policy.maxDecisionBlockAgeSeconds);
    expiresAt = expiryCandidates.length ? Math.min(...expiryCandidates) : null;
    if (expiresAt != null && expiresAt <= decisionTime) add('SNAPSHOT_EXPIRED', 'The snapshot evidence has expired');
  }

  const payload = {
    schemaVersion: 1,
    owner: owner ?? null,
    vault: vault ?? null,
    network,
    marketId: market.id,
    marketDigest: marketDigest(market),
    ...(feeExchangeRate ? { feeExchangeRate } : {}),
    triggerBlock: trade?.block ?? null,
    decisionBlock: pinned,
    trade,
    pool: verifiedPool,
    custody: verifiedCustody,
    quote: verifiedQuote,
    reference: verifiedReference,
    provenance: {
      network,
      market: { id: market.id, digest: marketDigest(market) },
      trade: trade ? { source: trade.source, hash: trade.hash, block: trade.block, logIndex: trade.log.index } : null,
      pool: { source: verifiedPool?.source ?? null, block: verifiedPool?.block ?? null },
      custody: { source: verifiedCustody?.source ?? null, asOf: verifiedCustody?.asOf ?? null },
      quote: verifiedQuote ? { source: verifiedQuote.source, block: verifiedQuote.block,
        observedAt: verifiedQuote.observedAt, fetchedAt: verifiedQuote.fetchedAt ?? null,
        observationKind: verifiedQuote.observationKind, deadline: verifiedQuote.deadline,
        snapshot: verifiedQuote.snapshot } : null,
      reference: verifiedReference ? { source: verifiedReference.source, observedAt: verifiedReference.observedAt,
        fetchedAt: verifiedReference.fetchedAt ?? null, observationKind: verifiedReference.observationKind,
        url: verifiedReference.url, snapshot: verifiedReference.snapshot } : null,
      decisionBlock: pinned,
    },
    policy,
    expiresAt,
  };
  const digest = sha256(payload);
  const result = {
    ...payload,
    decisionId: decisionId ?? null,
    digest,
    snapshotId: `snap:${digest}`,
    status: blockers.length ? 'HOLD' : 'READY',
    eligible: blockers.length === 0,
    verdict: blockers.length ? 'HOLD' : 'READY',
    reason: blockers[0]?.code ?? null,
    blockers,
    checks,
    display: {
      currentVault: currentVault ?? null,
      readAt: new Date(decisionTime * 1000).toISOString(),
      note: 'The current vault read is shown with its own timestamp and is not part of the pinned snapshot digest.',
    },
  };
  return result;
}

export function verifySnapshotDigest(snapshot) {
  if (!snapshot?.digest) return false;
  const payload = {
    schemaVersion: snapshot.schemaVersion ?? 1,
    owner: snapshot.owner, vault: snapshot.vault,
    network: snapshot.network, marketId: snapshot.marketId,
    triggerBlock: snapshot.triggerBlock, decisionBlock: snapshot.decisionBlock,
    trade: snapshot.trade, pool: snapshot.pool, custody: snapshot.custody,
    quote: snapshot.quote, reference: snapshot.reference,
    policy: snapshot.policy, expiresAt: snapshot.expiresAt,
  };
  if (snapshot.feeExchangeRate !== undefined) payload.feeExchangeRate = snapshot.feeExchangeRate;
  if (snapshot.marketDigest !== undefined) payload.marketDigest = snapshot.marketDigest;
  if (snapshot.provenance !== undefined) payload.provenance = snapshot.provenance;
  return sha256(payload) === snapshot.digest;
}

export function snapshotCalldata(snapshot) {
  return snapshot?.quote?.calldata ?? null;
}

export function snapshotTerms(snapshot) {
  if (!snapshot?.quote) return null;
  return {
    tokenIn: snapshot.quote.tokenIn, tokenOut: snapshot.quote.tokenOut, fee: snapshot.quote.fee,
    recipient: snapshot.quote.recipient, deadline: snapshot.quote.deadline,
    amountIn: snapshot.quote.amountIn, amountOutMinimum: snapshot.quote.minimumOut,
  };
}

export function blockTag(block) {
  return block?.number == null ? 'latest' : toQuantity(BigInt(block.number));
}

export { HASH, ADDRESS, ACCOUNT };
