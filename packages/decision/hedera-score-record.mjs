import { isDeepStrictEqual } from 'node:util';
import { scoreReduction } from './hedera-decision-score.mjs';
import { scoringCommitHash, scoringManifest } from './scoring-fingerprint.mjs';

function byId(rows, name) {
  if (!Array.isArray(rows)) throw new Error('Missing ' + name);
  const indexed = new Map();
  for (const row of rows) {
    if (typeof row?.id !== 'string' || !row.id || indexed.has(row.id)) throw new Error('Missing or duplicate ID in ' + name);
    indexed.set(row.id, row);
  }
  return indexed;
}

function reproduce(decision, row, summary) {
  const terms = row.terms ?? {};
  const structured = [row, terms, summary].filter(entry => entry && ('scoreInput' in entry || 'scoreOutput' in entry));
  const input = structured.length ? structured[0].scoreInput : {
    amount0: terms.amount0, amount1: terms.amount1, poolPriceBaseUnits: decision.pool?.priceBaseUnits,
    referencePriceBaseUnits: decision.reference?.priceBaseUnits, costs: '0',
  };
  const v2 = decision.quant?.version === 'quant-scoring-v2';
  if (!input || (v2 ? input.version !== 2 : input.version != null)) throw new Error('Wrong scoring input version');
  const amounts = v2 ? ['amount0', 'amount1', 'referencePriceBaseUnits', 'retained0', 'retained1', 'networkCost', 'feePips']
    : ['amount0', 'amount1', 'referencePriceBaseUnits', 'poolPriceBaseUnits'];
  if (!v2 && 'costs' in input) amounts.push('costs');
  for (const field of amounts) {
    const value = input[field];
    if (!(typeof value === 'string' && /^\d+$/.test(value)) && !(Number.isSafeInteger(value) && value >= 0)) {
      throw new Error('Invalid recorded ' + field);
    }
  }
  const { output } = scoreReduction(input);
  for (const entry of structured) {
    if (!isDeepStrictEqual(entry.scoreInput, input) || !isDeepStrictEqual(entry.scoreOutput, output)) {
      throw new Error('Recorded inputs or outputs differ');
    }
  }
  for (const [field, expected] of Object.entries({ amount0: terms.amount0, amount1: terms.amount1,
    referencePriceBaseUnits: decision.reference?.priceBaseUnits,
    ...(v2 ? { feePips: decision.pool?.fee } : { poolPriceBaseUnits: decision.pool?.priceBaseUnits }) })) {
    if (expected !== undefined && String(input[field]) !== String(expected)) throw new Error('Decision terms differ for ' + field);
  }
  if (row.score !== output.versusHold || (summary && summary.score !== output.versusHold) ||
      ('score' in terms && terms.score !== output.versusHold)) throw new Error('Recorded score differs from ' + output.versusHold);
  return { id: row.id, score: row.score, versusHold: output.versusHold };
}

export function verifyHederaScoreRecord(decision) {
  const failures = [], candidates = [];
  let scoring = null;
  try {
    if (!decision.quant?.version) throw new Error('Missing Quant version');
    scoring = scoringManifest(decision.quant.version);
    if (scoring.sha256 !== decision.quant.sha256 || scoringCommitHash(decision.quant.commit, scoring.version) !== scoring.sha256) {
      throw new Error('Expected a reproducible Quant revision matching the checkout');
    }
    const menu = byId(decision.candidates, 'decision candidates');
    const reductions = new Map(menu);
    reductions.delete('HOLD');
    reductions.delete('ESCALATE');
    if (!reductions.size) throw new Error('No reduction candidates');
    if (menu.has('HOLD') && menu.get('HOLD').score !== '0') throw new Error('Invalid HOLD baseline');
    if (menu.get('ESCALATE')?.score != null) throw new Error('Unexpected ESCALATE score');
    const summary = decision.scoring == null ? null : byId(decision.scoring.candidates, 'scoring candidates');
    if (summary && (summary.size !== reductions.size || [...reductions.keys()].some(id => !summary.has(id)))) {
      throw new Error('Scoring summary must cover the same reductions as the decision');
    }
    for (const row of reductions.values()) {
      try { candidates.push(reproduce(decision, row, summary?.get(row.id))); }
      catch (error) { failures.push(row.id + ': ' + error.message); }
    }
    if (decision.selected && (decision.selected.id !== decision.outcome ||
        !menu.has(decision.selected.id) || decision.selected.score !== menu.get(decision.selected.id).score)) {
      throw new Error('Selected candidate differs from the decision');
    }
    if (decision.rejected != null) {
      const rejected = byId(decision.rejected, 'rejected candidates');
      const expected = [...reductions.values()].filter(row => row.id !== decision.outcome);
      if (rejected.size !== expected.length || expected.some(row => rejected.get(row.id)?.score !== row.score)) {
        throw new Error('Rejected scores differ from the decision');
      }
    }
  } catch (error) { failures.push(error.message); }
  return { verified: failures.length === 0, scoring, candidates, failures };
}
