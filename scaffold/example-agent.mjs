// Replace this example with your Analyst implementation or call your existing agent here.
export function propose({ owner, agent, network }) {
  return {
    action: 'HOLD',
    reason: 'Read owner ' + owner.accountId + ' and agent ' + agent.accountId + ' on ' + network +
      '. This example has account balances only. An LP decision requires position and market data.',
  };
}
