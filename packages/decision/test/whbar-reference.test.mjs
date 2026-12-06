import test from 'node:test';
import assert from 'node:assert/strict';
import { checkWhbarReference } from '../check-whbar-reference.mjs';
import { hexAddress } from '../testnet-market-replay.mjs';
import evidence from '../../../docs/evidence/hedera-whbar-usdc-size-quotes-2026-12-06.json' with { type: 'json' };

test('size, direction and token identity constrain alternate WHBAR quotes', async () => {
  const block = { number: '0x123', hash: '0xabc', timestamp: '0x456' };
  const whbar = hexAddress(evidence.ids.whbar);
  const usdc = hexAddress(evidence.ids.usdc);
  async function read(to, abi, method, args, extra, at) {
    assert.equal(at, block.number);
    if (method === 'getPair') return [evidence.v1];
    if (method === 'getPool') return [evidence.v2];
    if (method === 'decimals') return [to === whbar ? 8n : 6n];
    if (method === 'token0') return [whbar];
    if (method === 'token1') return [usdc];
    if (method === 'fee') return [1500n];
    if (method === 'getReserves') return [1n, 2n, 3n];
    if (method === 'liquidity') return [4n];
    if (method === 'getAmountsOut') return [[args[0], 1_000_000n]];
    assert.equal(method, 'quoteExactInput');
    if (args[0].startsWith(whbar)) throw Error('TOKEN_NOT_ASSOCIATED_TO_ACCOUNT');
    return [args[1] === 50_000n ? 1_030_000n : 1_030_001n];
  }
  const report = await checkWhbarReference(block, read);
  assert.deepEqual(report.sizes.map(row => row.status), ['UNAVAILABLE', 'UNAVAILABLE', 'WITHIN_BAND', 'DIVERGENT']);
  assert.equal(report.executionEligible, false);
  await assert.rejects(checkWhbarReference(block, (...args) => args[2] === 'getPair' ? [usdc] : read(...args)), /identity/);
});
