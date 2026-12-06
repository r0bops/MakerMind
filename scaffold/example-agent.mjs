// Replace this example with your Analyst implementation or call your existing agent here.
export function propose({ owner, agent, network }) {
  if (!agent) {
    return {
      action: 'HOLD',
      reason: 'Only the owner’s HBAR balance is available. This starter needs an LP position and a market quote to recommend a liquidity change.',
    };
  }
  return {
    action: 'HOLD',
    reason: 'Read owner ' + owner.accountId + ' and agent ' + agent.accountId + ' on ' + network +
      '. This example has account balances only. An LP decision requires position and market data.',
  };
}
