import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scoreReduction, verifyReductionScores } from '../hedera-decision-score.mjs';

test('a reduction score uses the shared Quant versus-hold arithmetic', () => {
  const scored = scoreReduction({ amount0: '1131288', amount1: '1218104',
    poolPriceBaseUnits: '97827423', referencePriceBaseUnits: '99985000' });
  assert.equal(scored.output.projectedValue, (1131288n * 97827423n / 100_000_000n + 1218104n).toString());
  assert.equal(scored.output.holdValue, (1131288n * 99985000n / 100_000_000n + 1218104n).toString());
  assert.equal(scored.output.costs, '0');
  assert.equal(scored.output.versusHold, (BigInt(scored.output.projectedValue) - BigInt(scored.output.holdValue)).toString());
  assert.deepEqual(scoreReduction(scored.input), scored);
});

test('the recorded input reproduces the recorded score and a changed input fails', () => {
  const scored = scoreReduction({ amount0: '1000000', amount1: '1000000', poolPriceBaseUnits: '99000000',
    referencePriceBaseUnits: '100000000', costs: '10' });
  assert.equal(verifyReductionScores([{ id: 'reduce', scoreInput: scored.input, scoreOutput: scored.output }]).verified, true);
  const tampered = { id: 'reduce', scoreInput: scored.input, scoreOutput: { ...scored.output, versusHold: '1' } };
  const checked = verifyReductionScores([tampered]);
  assert.equal(checked.verified, false);
  assert.match(checked.failures[0], /does not reproduce/);
});
