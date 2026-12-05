import { execute, runPass } from './desk-engine.js';

export const MARKET_CASES = {
  quiet: { name: 'Quiet market', description: 'Hold the price steady and compare changing a range with keeping the current LP position.', moves: [0], vol: 0.01 },
  buy: { name: 'Buy pressure', description: 'Preview a buy of mmrUSDC, then run the swap with the funded testnet trader to move the SaucerSwap pool price.' },
  whipsaw: { name: 'Price whipsaw', description: 'Move 3% above the opening price, 3% below it, then back to the opening price. Follow the LP through each reversal.', moves: [3, -3, 0] },
  depeg: { name: 'Stablecoin depeg and recovery', description: 'Play the March 2023 USDC depeg. Compare the desk, passive LP, rule-based LP and holding through the recovery.', replay: true },
  flow: { name: 'Liquidity shifts between venues', description: 'Route 90% of simulated order flow to Uniswap. Compare aligned quotes with a divergent destination quote.', moves: [0], vol: 0.01 },
  hims: { name: 'Weekend stock squeeze', description: 'Play the HIMS weekend pool history and inspect how the desk responded while the underlying stock market was closed.', replay: true },
};

export function startMarketCase(id, desk, market, guardrail, approval, divergent) {
  const base = market.price;
  return { id, initial: desk, desk, base, observedAt: market.at, guardrail, approval, divergent,
    prices: [base], steps: [], events: [] };
}

export function advanceMarketCase(run) {
  const spec = MARKET_CASES[run.id];
  const index = run.steps.length;
  if (run.desk.pending || index >= spec.moves.length) return run;
  const price = run.base * (1 + spec.moves[index] / 100);
  // Each synthetic step spans one hour. The whipsaw uses RMS of the hourly log returns seen so far.
  const prices = [...run.prices, price];
  const vol = spec.vol ?? Math.sqrt(prices.slice(1).reduce((sum, p, i) => sum + Math.log(p / prices[i]) ** 2, 0) / (prices.length - 1));
  const at = run.observedAt + (index + 1) * 3_600_000;
  const result = runPass(run.desk, { price, dialVol: vol, liveVol: vol, at, elapsedHours: 1, guardrail: run.guardrail,
    approval: run.approval, flowShares: run.id === 'flow' ? [0.03, 0.07, 0.90] : undefined,
    outOfSync: run.id === 'flow' && run.divergent ? { uniswap: 'simulated 5% quote divergence' } : {} });
  return { ...run, prices, desk: result.desk, steps: [...run.steps, { price, vol, at }], events: [...run.events, ...result.events] };
}

export function decideMarketCase(run, approved) {
  const pending = run.desk.pending;
  if (!pending) return run;
  const at = run.steps.at(-1).at;
  const events = [{ id: pending.id + ':owner', type: 'approval.owner', actor: 'Owner', payload: { approved, action: pending.label }, at }];
  const desk = approved ? execute(run.desk, pending, { id: pending.id, at, events, injected: true }) : { ...run.desk, pending: null };
  return { ...run, desk, events: [...run.events, ...events] };
}
