export function rejectionMessage(decision) {
  return [
    'MakerMind owner decision rejection',
    decision.network,
    decision.owner,
    decision.vault,
    decision.id,
    decision.termsHash,
  ].join('\n');
}
