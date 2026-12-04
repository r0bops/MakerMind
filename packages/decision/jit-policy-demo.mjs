import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { Wallet } from 'ethers';
import { createPolicyServer, mockPolicyConsumer } from './jit-policy.mjs';

const { plan } = JSON.parse(readFileSync(new URL('./fixtures/hedera-spot-hedge-run.json', import.meta.url), 'utf8'));
const market = 'hedera:testnet:mmrusdc/mmrusd';
const signer = Wallet.createRandom();
const now = Math.floor(Date.now() / 1000);
const server = createPolicyServer({ signer, market, price: plan.price, now: () => now,
  mandate: { maxAllocation: '5000000', makerFeeBps: 2, adverseFlowBps: 10, maxPriceDeviationBps: 50,
    fixedCosts: '3000', ttlSeconds: 20 } });

server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const url = 'http://127.0.0.1:' + server.address().port + '/v1/jit-policy';
  const request = { requestId: 'mock-aqua0-1', consumer: 'mock-aqua0', market, amount: '8500000', price: '994900' };
  const ask = async (value) => {
    const reply = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
    assert.ok(reply.ok, 'Local policy API failed');
    return reply.json();
  };
  const offer = await ask(request);
  assert.equal(offer.decision, 'ALLOW');
  assert.equal(offer.policy.allocationLimit, '5000000');
  const consumer = mockPolicyConsumer({ issuer: signer.address, consumer: request.consumer, market });
  const use = { now: now + 1, requestId: request.requestId, amount: '5000000', price: request.price };
  assert.throws(() => consumer(offer, { ...use, now: offer.policy.expiresAt }), /expired/);
  assert.throws(() => consumer(offer, { ...use, amount: '5000001' }), /outside signed bounds/);
  assert.throws(() => consumer(offer, { ...use, amount: '4999999' }), /outside signed bounds/);
  assert.throws(() => consumer(offer, { ...use, price: String(BigInt(offer.policy.minPrice) - 1n) }), /outside signed bounds/);
  assert.throws(() => consumer({ ...offer, policy: { ...offer.policy, allocationLimit: '6000000' } }, use), /Untrusted policy signer/);
  assert.deepEqual(consumer(offer, use), { consumed: true, requestId: request.requestId });
  assert.throws(() => consumer(offer, use), /already used/);
  const decline = await ask({ ...request, requestId: 'mock-aqua0-2', price: '991100' });
  assert.equal(decline.reason, 'HOLD_WINS_AFTER_COSTS');
  console.log(JSON.stringify({ issuer: signer.address, offer, checks: ['signature', 'allocation', 'expiry', 'duplicate', 'holding-decline'],
    decline, oneInchAqua: 'deferred' }, null, 2));
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}
