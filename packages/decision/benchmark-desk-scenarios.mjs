// Walk the desk's finite simulated paths using the same transitions as its UI.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesk, GUARDRAILS, summary } from '../dashboard/lib/desk-engine.js';
import { MARKET_CASES, advanceMarketCase, decideMarketCase, startMarketCase } from '../dashboard/lib/market-scenarios.js';

const out = process.argv[2];
if (!out) throw new Error('Supply a results directory');
const rows = [];
const market = { price: 100, at: 1800000000000 };
const approvalProfiles = [
  { name: 'automatic', mode: 'auto', approve: true },
  { name: 'selected-approve', mode: 'selected', approve: true },
  { name: 'selected-reject', mode: 'selected', approve: false },
  { name: 'manual-approve', mode: 'manual', approve: true },
  { name: 'manual-reject', mode: 'manual', approve: false },
];
const signal = e => e.type === 'execution.receipt';
for (const [scenario, spec] of Object.entries(MARKET_CASES).filter(([, s]) => s.moves)) {
  for (const divergent of scenario === 'flow' ? [false, true] : [false]) {
    for (const [policy, guardrail] of Object.entries(GUARDRAILS)) {
      for (const capital of [10, 10000]) {
        for (const profile of approvalProfiles) {
          const approval = { mode: profile.mode, ask: ['shift', 'reduce'] };
          let run = startMarketCase(scenario, createDesk({ price: market.price, capital }), market, guardrail, approval, divergent);
          const row = { scenario, divergent, policy, capital, approval: profile.name, steps: [] };
          for (const move of spec.moves) {
            const previous = run.events.length;
            run = advanceMarketCase(run);
            const events = run.events.slice(previous);
            const proposals = events.filter(e => e.type === 'proposal').map(e => e.payload.action);
            const scores = events.find(e => e.type === 'score')?.payload.options;
            assert(scores?.length && scores.every(s => Number.isFinite(s.score)));
            assert.equal(run.prices.at(-1), market.price * (1 + move / 100));
            const risks = events.filter(e => e.type === 'risk.verdict').map(e => e.payload);
            assert(risks.length);
            const pending = Boolean(run.desk.pending);
            if (pending) {
              assert(!events.some(signal));
              assert.equal(advanceMarketCase(run), run);
              const before = run.events.length;
              run = decideMarketCase(run, profile.approve);
              assert.equal(run.events.slice(before).filter(signal).length, Number(profile.approve));
              assert.equal(run.desk.pending, null);
            }
            const receipts = run.events.slice(previous).filter(signal);
            assert(receipts.every(r => risks.some(v => v.status !== 'VETO' && v.action === r.payload.action)));
            if (divergent) assert(!run.events.slice(previous).some(e =>
              e.type === 'venue.transfer' && e.payload.venues.at(-1) === 'uniswap'));
            assert(Object.values(summary(run.desk)).every(Number.isFinite));
            row.steps.push({ proposals, scores, risks, pending, fills: receipts.map(r => r.payload.action) });
          }
          assert.equal(advanceMarketCase(run), run);
          rows.push(row);
        }
      }
    }
  }
}
writeFileSync(join(out, 'desk-scenario-paths.json'), JSON.stringify(rows, null, 2));
console.log(rows.length, 'configurations,', rows.flatMap(r => r.steps).length, 'steps passed');
