// Evaluate the position actually held by the configured vault at the decision block.
import { isExecutableReferenceKind } from './hedera-market.mjs';
import { STANDING_REDUCTION, checkStandingReduction } from './desk-mandate.mjs';
import { decisionQuestions, evaluateDecisionModels, resolveModelProposal } from './decision-models.mjs';
import { reductionFeeBudget, scoreFundedReduction } from './hedera-decision-score.mjs';
import { prepareDeskDecision } from './desk-preparation.mjs';
import { sha256 } from './trail.mjs';

export async function evaluateFundedPosition(report, { readNonce, coordination, autonomousPosition, vote = evaluateDecisionModels }) {
  const { snapshot, qualification, market: { config } } = report;
  const base = { owner: config.vault.owner, vault: config.vault.id, serial: snapshot.custody?.serial ?? null,
    snapshotDigest: snapshot.digest, block: snapshot.decisionBlock?.number ?? null, capturedAt: report.capturedAt ?? null };
  const finish = (outcome, reason, evidence = {}) => {
    const result = { ...base, outcome, reason, ...evidence };
    return { result: { ...result, decisionId: 'desk:' + sha256(result) } };
  };
  if (!snapshot.eligible || !qualification.eligible || !qualification.executionReady || !isExecutableReferenceKind(snapshot.reference?.kind)) {
    const reasons = [!snapshot.eligible && snapshot.reason, !qualification.eligible && qualification.reason,
      ...(qualification.executionBlockers?.map(blocker => blocker.detail || blocker.code) ?? [qualification.executionReason]),
      !qualification.executionBlockers?.length && !isExecutableReferenceKind(snapshot.reference?.kind) && 'The mapped benchmark cannot authorize a reduction.'];
    const blockers = [...(snapshot.blockers ?? []), ...(qualification.blockers ?? []), ...(qualification.executionBlockers ?? [])].map(b => b.code);
    if (snapshot.reason) blockers.push(snapshot.reason);
    if (qualification.reason) blockers.push(qualification.reason);
    if (qualification.executionReason) blockers.push(qualification.executionReason);
    if (!isExecutableReferenceKind(snapshot.reference?.kind)) blockers.push('REFERENCE_READ_ONLY');
    return finish('HOLD', [...new Set(reasons.filter(Boolean))].join(' · ') || 'The execution gate is closed.',
      { modelUsage: 'skipped-policy', blockers: [...new Set(blockers)] });
  }
  const { custody, pool, reference } = snapshot;
  // The configured pair has six decimals on both sides and a USD-mapped quote.
  const rate = snapshot.feeExchangeRate;
  const feeBudget = reductionFeeBudget(config, rate, Date.now() / 1000);
  if (!feeBudget) return finish('HOLD', 'A current fee valuation is unavailable for this pair.', { modelUsage: 'skipped-policy' });
  const delegated = Boolean(autonomousPosition);
  const mandate = qualification.mandate;
  const deadline = Math.min(snapshot.expiresAt, rate.expiration_time, mandate?.expiry ?? Infinity);
  const delegatedTerms = delegated ? { nonce: '0', mandateExpiry: mandate?.expiry } : {};
  if (delegated) {
    try {
      checkStandingReduction({ scope: autonomousPosition, vault: base.vault, mandate,
        terms: { ...delegatedTerms, serial: base.serial, deadline } });
    } catch (error) {
      return finish('BLOCKED', error.message, { modelUsage: 'skipped-policy' });
    }
  }
  const sizesBps = delegated ? [Math.floor(mandate.maxReductionBps / 2), mandate.maxReductionBps].filter(bps => bps > 0) : [2500, 5000];
  const reductions = sizesBps.map(bps => {
    const percent = bps / 100;
    const liquidity = BigInt(custody.liquidity) * BigInt(bps) / 10000n;
    const { input, output } = scoreFundedReduction({ liquidity, pool, custody, reference, feeBudget });
    const amount0 = BigInt(input.amount0), amount1 = BigInt(input.amount1);
    const withinMandate = !qualification.mandate || bps <= qualification.mandate.maxReductionBps;
    const eligible = withinMandate && liquidity > 0n && BigInt(output.versusHold) > 0n;
    return { id: 'REDUCE_' + percent, label: 'Reduce by ' + percent + '%', score: output.versusHold,
      description: 'Remove ' + liquidity + ' liquidity units. Net at convergence versus keeping the LP: ' + output.versusHold + ' quote base units.',
      eligible, reason: eligible ? null : withinMandate ? 'No positive score versus holding' : 'Exceeds the reduction mandate', scoreInput: input, scoreOutput: output,
      terms: { serial: custody.serial, liquidity: String(liquidity), amount0Min: String(amount0 * 99n / 100n), amount1Min: String(amount1 * 99n / 100n) } };
  });
  const candidates = [{ id: 'HOLD', eligible: true, score: '0', description: 'Keep the current liquidity.' },
    ...reductions, { id: 'ESCALATE', eligible: true, description: 'Ask the owner to review insufficient evidence.' }];
  const questions = decisionQuestions(candidates);
  questions.decision.instructions = 'Choose from the eligible Hedera LP candidates using the pinned position, prices and scores. Hold when no reduction is justified. Escalate when evidence is insufficient.';
  const models = await vote({ state: JSON.stringify({ snapshot, candidates }), questions });
  const { outcome, reason } = resolveModelProposal({ ...models, candidates });
  if (['HOLD', 'ESCALATE'].includes(outcome)) return finish(outcome, reason, { candidates, models });
  const candidate = reductions.find(item => item.id === outcome);
  const terms = { ...candidate.terms, deadline, ...(delegated ? delegatedTerms : { nonce: String(BigInt(await readNonce(snapshot)) + 1n) }) };
  const plan = { owner: base.owner, vault: base.vault, asset: config.base.symbol + '/' + config.quote.symbol,
    action: 'reduction', authorization: delegated ? STANDING_REDUCTION : undefined, terms, snapshot, mandate: qualification.mandate, market: config, candidate, candidates, coordination,
    scoreInput: { kind: 'hedera-reduction', ...candidate.scoreInput } };
  const prepared = prepareDeskDecision(plan);
  return { result: { ...base, quant: prepared.decision.quant, decisionId: prepared.decision.id, outcome, reason, models, candidates }, plan, prepared };
}
