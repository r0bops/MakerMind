import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreMainnetShift, attachPilotFeeCaps, reviewMainnetShift } from '../mainnet-decision.mjs';
import { venues } from '../mainnet-setup.mjs';

function report() {
  return {
    validUntil: 1000,
    policy: { maxDivergenceBps: 50 },
    priceChecks: {},
    references: { ethTrade: { priceBaseUnits: '140000000000' }, usdcTrade: { priceBaseUnits: '100000000' } },
    markets: venues,
    hederaVault: {
      heartbeatDeadline: '1000',
      reduction: {
        serial: '1',
        units: '1000000',
        range: [-27000, -26010],
        minimum: ['10000', '10000'],
        expected: ['10020', '10020'],
        approve: { chainId: 295 },
        execute: { chainId: 295 },
      },
    },
    ethereumMint: {
      action: 'increase',
      status: 'simulated',
      range: [203000, 204800],
      tokenId: '1',
      mint: { chainId: 1 },
      approvals: [],
      simulation: { liquidity: '1000000', used: ['20000', '200000000000'] },
    },
    rebalance: { status: 'unsigned-proposal' },
  };
}
test('mainnet principal comparison uses HTS and Ethereum units, charges both fees and never calls AI on a loss', async () => {
  const r = report(),
    hbarTrade = {
      snapshot: 'kraken:HBARUSD:trade:1',
      observationKind: 'provider-timestamp',
      observedAt: 99,
      priceBaseUnits: '5000000',
    };
  r.feeEnvelope = await attachPilotFeeCaps(
    r,
    { hedera: async () => '0x64', ethereum: async () => '0x3b9aca00', hbarTrade },
    () => 100000
  );
  const a = scoreMainnetShift(r, 10n),
    b = scoreMainnetShift(r, 20n);
  assert.equal(BigInt(a.usdMicros.versusHold) - BigInt(b.usdMicros.versusHold), 10n);
  r.quant = scoreMainnetShift(r, BigInt(r.feeEnvelope.totalUsdMicros));
  assert(BigInt(r.quant.usdMicros.versusHold) < 0n);
  assert.equal((await reviewMainnetShift(r, { analyst: () => assert.fail(), apiKey: 'fixture' })).outcome, 'HOLD');
  assert(r.hederaVault.reduction.approve.gasPrice && r.ethereumMint.mint.gas);
});
test('affirmative analyst still requires a fresh independent risk review', async () => {
  const r = report();
  r.quant = { usdMicros: { versusHold: '1' } };
  const analyst = async () => ({ choice: 'SHIFT', executeProbability: 0.9 });
  const answer = { verdict: 'APPROVE', evidenceMatch: 1, executionSafe: 1, policyBreach: 0 };
  const cfg = { apiKey: 'fixture', now: () => 100000, analyst, risk: async () => answer };
  assert.equal((await reviewMainnetShift(r, cfg)).outcome, 'OWNER_REVIEW');
  assert.equal(
    (await reviewMainnetShift(r, { ...cfg, risk: async () => ({ ...answer, executionSafe: 0.1 }) })).outcome,
    'ESCALATE'
  );
  assert.equal(
    (await reviewMainnetShift(r, { ...cfg, risk: async () => ({ ...answer, policyBreach: 0.8 }) })).outcome,
    'VETO'
  );
  assert.equal((await reviewMainnetShift(r, { ...cfg, now: () => 1000000 })).outcome, 'ESCALATE');
});
