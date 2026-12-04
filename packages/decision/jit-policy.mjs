import { createServer } from 'node:http';
import { getAddress, verifyTypedData } from 'ethers';
import { tokenUnits, validatePriceMark } from './price-mark.mjs';
import { scoreAgainstHolding } from './holding-score.mjs';
import { sha256 } from './trail.mjs';

const BPS = 10000n;
const AMOUNT_SCALE = 1000000n;
const DOMAIN = { name: 'MakerMind Liquidity Policy', version: '1', chainId: 296 };
const TYPES = { LiquidityPolicy: [
  { name: 'requestId', type: 'string' },
  { name: 'consumer', type: 'string' },
  { name: 'market', type: 'string' },
  { name: 'valuation', type: 'string' },
  { name: 'minAllocation', type: 'uint256' },
  { name: 'allocationLimit', type: 'uint256' },
  { name: 'minPrice', type: 'uint256' },
  { name: 'maxPrice', type: 'uint256' },
  { name: 'expiresAt', type: 'uint64' },
] };
const safeKey = (value) => typeof value === 'string' && /^[a-z0-9:_./-]{1,100}$/i.test(value);
const hold = (reason) => ({ decision: 'DECLINE', reason });
const ceil = (a, b) => (a + b - 1n) / b;

function signingDomain(chainId, verifyingContract) {
  return verifyingContract ? { ...DOMAIN, chainId, verifyingContract: getAddress(verifyingContract) } : { ...DOMAIN, chainId };
}

export async function issueLiquidityPolicy(request, { market, price, mandate, signer, now, chainId = DOMAIN.chainId, verifyingContract }) {
  if (!request || !safeKey(request.requestId) || !safeKey(request.consumer) || request.market !== market) return hold('UNKNOWN_REQUEST_SCOPE');
  const mark = validatePriceMark(price);
  if (!mark.valid) return hold(mark.reason);
  const quotedPrice = tokenUnits(request.price, 'request price');
  const requested = tokenUnits(request.amount, 'requested allocation');
  const limit = tokenUnits(mandate.maxAllocation, 'mandate allocation');
  const feeBps = BigInt(mandate.makerFeeBps);
  const lossBps = BigInt(mandate.adverseFlowBps);
  const spread = BigInt(mandate.maxPriceDeviationBps);
  if (limit === 0n || spread < 0n || spread >= BPS || feeBps < 0n || feeBps >= BPS ||
    lossBps < 0n || lossBps >= BPS || !Number.isSafeInteger(now) || !Number.isSafeInteger(mandate.ttlSeconds) ||
    mandate.ttlSeconds <= 0 || mandate.ttlSeconds > 60) throw new Error('Invalid liquidity policy mandate');
  const allocation = requested < limit ? requested : limit;
  const reference = BigInt(price.reference.priceBaseUnits);
  const referenceFloor = ceil(reference * (BPS - spread), BPS);
  const maxPrice = reference * (BPS + spread) / BPS;
  if (quotedPrice < referenceFloor || quotedPrice > maxPrice || allocation === 0n) return hold('PRICE_OR_SIZE_LIMIT');
  const gross = allocation * quotedPrice / AMOUNT_SCALE;
  const benchmark = allocation * reference / AMOUNT_SCALE;
  const credits = gross * feeBps / BPS;
  const costs = benchmark * lossBps / BPS + tokenUnits(mandate.fixedCosts, 'policy fixed cost');
  const result = scoreAgainstHolding(gross + credits, benchmark, costs);
  if (result.versusHold <= 0n) return hold('HOLD_WINS_AFTER_COSTS');
  const grossFloor = ceil((benchmark + costs + 1n) * BPS, BPS + feeBps);
  const economicFloor = ceil(grossFloor * AMOUNT_SCALE, allocation);
  const minPrice = economicFloor > referenceFloor ? economicFloor : referenceFloor;
  const policy = { requestId: request.requestId, consumer: request.consumer, market, valuation: sha256(price),
    minAllocation: allocation.toString(), allocationLimit: allocation.toString(), minPrice: minPrice.toString(),
    maxPrice: maxPrice.toString(), expiresAt: now + mandate.ttlSeconds };
  const signature = await signer.signTypedData(signingDomain(chainId, verifyingContract), TYPES, policy);
  return { decision: 'ALLOW', policy, signature, mode: 'advisory', estimatedVersusHold: result.versusHold.toString() };
}

export function mockPolicyConsumer({ issuer, consumer, market, chainId = DOMAIN.chainId, verifyingContract }) {
  const used = new Set();
  return ({ policy, signature }, { now, requestId, amount, price }) => {
    if (!policy || !Number.isSafeInteger(now) || !Number.isSafeInteger(policy.expiresAt) || now >= policy.expiresAt) {
      throw new Error('Policy expired or invalid');
    }
    if (policy.consumer !== consumer || policy.market !== market || policy.requestId !== requestId) throw new Error('Policy scope mismatch');
    const recovered = verifyTypedData(signingDomain(chainId, verifyingContract), TYPES, policy, signature);
    if (getAddress(recovered) !== getAddress(issuer)) throw new Error('Untrusted policy signer');
    const input = tokenUnits(amount, 'requested fill amount');
    const fillPrice = tokenUnits(price, 'requested fill price');
    if (input < BigInt(policy.minAllocation) || input > BigInt(policy.allocationLimit) ||
      fillPrice < BigInt(policy.minPrice) || fillPrice > BigInt(policy.maxPrice)) {
      throw new Error('Fill is outside signed bounds');
    }
    if (used.has(requestId)) throw new Error('Policy already used');
    used.add(requestId);
    return { consumed: true, requestId };
  };
}

export function createPolicyServer(configuration) {
  const reply = (response, status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(body));
  };
  return createServer(async (incoming, response) => {
    if (incoming.method !== 'POST' || incoming.url !== '/v1/jit-policy') return reply(response, 404, { reason: 'NOT_FOUND' });
    try {
      const chunks = [];
      let received = 0;
      for await (const chunk of incoming) {
        received += chunk.length;
        if (received > 4096) return reply(response, 413, { reason: 'REQUEST_TOO_LARGE' });
        chunks.push(chunk);
      }
      const request = JSON.parse(Buffer.concat(chunks));
      const offer = await issueLiquidityPolicy(request, { ...configuration, now: configuration.now() });
      return reply(response, 200, offer);
    } catch {
      return reply(response, 400, { reason: 'INVALID_REQUEST' });
    }
  });
}
