// An operator may opt a dedicated position into the owner-installed testnet mandate.
// Recheck the same owner grant before signing and relay, even after a restart.
export const STANDING_REDUCTION = 'standing-reduction';
export function checkStandingReduction({ scope, vault, terms, mandate, now = Math.floor(Date.now() / 1000) }) {
  if (!scope || scope !== vault + ':' + terms.serial) throw new Error('Position is outside the configured autonomous scope');
  if (!mandate?.autoReduce || mandate.autoRangeChange !== false || mandate.maxActionsPerDay !== 1 ||
      !Number.isInteger(mandate.maxReductionBps) || mandate.maxReductionBps < 1 || mandate.maxReductionBps > 500) {
    throw new Error('The demo requires a reduction-only mandate capped at 5% and one action per day');
  }
  if (!Number.isSafeInteger(mandate.expiry) || mandate.expiry <= now || mandate.expiry > now + 600 ||
      !Number.isSafeInteger(terms.deadline) || terms.mandateExpiry !== mandate.expiry || terms.deadline > mandate.expiry || terms.deadline <= now) {
    throw new Error('The reduction must belong to the current ten-minute mandate and daily allowance');
  }
  if (String(terms.nonce) !== '0') throw new Error('Mandated reductions emit nonce zero');
}
