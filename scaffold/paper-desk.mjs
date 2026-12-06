// Browser-scoped paper inventory. Output is a local ledger entry; no signing or transaction builder.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { scoreAgainstHolding } from '../packages/decision/holding-score.mjs';
import { decisionQuestions } from '../packages/decision/decision-models.mjs';
import { deriveRiskVerdict, riskOfficerQuestions } from '../packages/decision/risk-officer-review.mjs';
import { readSetupMarket, hederaRpc, venues } from '../packages/decision/mainnet-setup.mjs';
import { PRICE_SCALE, quotePerBaseScaled } from '../packages/decision/uniswap-math.mjs';
import { portfolio } from '../packages/decision/scaffold-portfolio.mjs';
import { example, readAccount } from './operator-profile.mjs';
import { belowReserve } from './reserve-rule.mjs';
import { findModel } from './model-providers.mjs';
import { queryRole } from './model-agents.mjs';

const moves = { flat: 0, up: 0.05, down: -0.05, stale: 0, ethDemand: 0.03, ethDelay: -0.05 };
const headlines = {
  ethDemand: 'Ethereum payment pilot sparks demand for ETH',
  ethDelay: 'Ethereum upgrade delay weighs on ETH',
};
const modelModule = 'scaffold/model-agents.mjs';
const fee = venues.hedera.fee / 1e6;
const value = (inventory, price) => inventory.usdc + inventory.weth * price;

function poolPrice(market) {
  const price = Number(quotePerBaseScaled({ sqrtPriceX96: market.sqrtPriceX96, quoteDecimals: market.decimals[0],
    baseDecimals: market.decimals[1] })) / Number(PRICE_SCALE);
  assert(Number.isFinite(price) && price > 0, 'WETH pool price unavailable.');
  return price;
}

async function observeWeth() {
  const market = await readSetupMarket(venues.hedera, hederaRpc);
  return { price: poolPrice(market), block: String(BigInt(market.head.number)),
    at: new Date(Number(BigInt(market.head.timestamp)) * 1000).toISOString() };
}

export async function startPaper(profile, revision) {
  const [wallet, market, agent] = await Promise.all([portfolio(profile, 'hedera', ''),
    readSetupMarket(venues.hedera, hederaRpc),
    Number(profile.desk.reserveHbar) > 0 ? readAccount('mainnet', profile.agentAccount, 'agent') : null]);
  const { USDC, WETH, erc20Weth } = wallet.balances;
  assert(erc20Weth != null, 'ERC-20 WETH balance unavailable. Refresh the snapshot.');
  const inventory = { usdc: Number(USDC), weth: Number(WETH) + Number(erc20Weth) };
  assert(inventory.usdc > 0 || inventory.weth > 0, 'The owner has no USDC or WETH available to copy.');
  const price = poolPrice(market);
  return { id: randomUUID(), revision, owner: wallet.owner, balances: wallet.balances, walletBlock: wallet.block,
    marketBlock: String(BigInt(market.head.number)), observedAt: wallet.observedAt, reserveMet: !agent || !belowReserve(agent.balanceTinybar, profile.desk.reserveHbar),
    opening: inventory, inventory, openingPrice: price, price, step: 0, history: [] };
}

export async function advancePaper(book, scenario, profile, directory, ask = queryRole, report = () => {}, readMark = observeWeth) {
  assert(Object.hasOwn(moves, scenario), 'Choose a paper scenario.');
  assert([example, modelModule].includes(profile.module), 'Choose a built-in Analyst or a configured model for paper trading.');
  assert(!profile.desk.riskModule || profile.desk.riskModule === modelModule, 'Choose the built-in Risk Officer or a configured model for paper trading.');
  report({ role: 'Quant', status: 'Scoring', detail: 'Comparing the available paper trades with holding.' });
  let news;
  const move = moves[scenario];
  if (Object.hasOwn(headlines, scenario)) {
    report({ role: 'Quant', status: 'Reading price', detail: 'Reading the WETH/USDC pool on Hedera mainnet.' });
    const reference = await readMark();
    news = { hypothetical: true, headline: headlines[scenario], move, reference };
  }
  const basePrice = scenario === 'stale' ? book.price : news?.reference.price ?? book.openingPrice;
  const price = basePrice * (1 + move);
  // The scenario assumes another half-size move in the same direction for scoring only.
  const projected = price * (1 + move / 2);
  const hold = book.inventory, budget = value(hold, price) / 4;
  const spend = Math.floor(Math.min(hold.usdc, budget) * 1e6) / 1e6;
  const sell = Math.floor(Math.min(hold.weth, budget / price) * 1e8) / 1e8;
  const bought = Math.floor(spend / price * (1 - fee) * 1e8) / 1e8;
  const received = Math.floor(sell * price * (1 - fee) * 1e6) / 1e6;
  const menu = [{ id: 'HOLD', description: 'Keep the paper inventory.', inventory: hold }];
  if (spend > 0 && bought > 0) menu.push({ id: 'BUY', description: 'Buy paper WETH using USDC.',
    inventory: { usdc: hold.usdc - spend, weth: hold.weth + bought } });
  if (sell > 0 && received > 0) menu.push({ id: 'SELL', description: 'Sell paper WETH for USDC.',
    inventory: { usdc: hold.usdc + received, weth: hold.weth - sell } });
  const scores = menu.map(c => ({ id: c.id, gain: scoreAgainstHolding(value(c.inventory, projected), value(hold, projected), 0).versusHold }));
  const best = scores.reduce((a, b) => a.gain >= b.gain ? a : b);
  const evidence = { mode: 'paper only', scenario, ...(news && { news }), price, projected, reserveMet: book.reserveMet, inventory: hold, scores, maxTradeFraction: 0.25 };
  let choice = best.id, analyst = 'Rule-based Analyst', reviewer = 'Built-in risk policy', verdict = 'PASS', reason;
  report({ role: 'Quant', status: 'Scored', ...(news && { news }), detail: scores.map(s => s.id + ' ' + s.gain.toFixed(6)).join(' · ') + ' USDC vs holding.' });
  report({ role: 'Analyst', status: 'Reviewing', detail: 'Choosing from the scored paper trades.' });
  if (profile.module !== example) {
    const model = findModel(profile.desk.analystModel ?? 'jev', profile.desk.analystConnection);
    analyst = model.label;
    const questions = decisionQuestions([...menu, { id: 'ESCALATE', description: 'Request more evidence.' }]);
    questions.execute_now.instructions = 'Does the simulated evidence support applying this action to the paper balances?';
    questions.decision.instructions = 'Choose a hypothetical paper action using the projected scores versus HOLD. Escalate if the simulated feed is stale.';
    try {
      const vote = await ask('analyst', model, JSON.stringify(evidence), questions, directory);
      choice = vote.choice;
      if (['BUY', 'SELL'].includes(choice) && !(Number.isFinite(vote.executeProbability) && vote.executeProbability >= 0.5)) {
        choice = 'ESCALATE';
        reason = 'The Analyst declined to apply the paper trade.';
      }
    }
    catch { choice = 'ESCALATE'; reason = 'Analyst model unavailable.'; }
  }
  const selected = menu.find(c => c.id === choice);
  if (!selected) { verdict = 'ESCALATE'; reason ??= 'Analyst requested review.'; }
  report({ role: 'Analyst', status: choice, detail: analyst + ' proposed ' + choice + '.' });
  report({ role: 'Risk Officer', status: 'Checking', detail: 'Checking the price, agent reserve and proposed size.' });
  if (scenario === 'stale') { verdict = 'VETO'; reason = 'Scenario price is marked stale.'; }
  else if (!book.reserveMet) { verdict = 'VETO'; reason = 'Agent balance at the snapshot was below the saved HBAR reserve.'; }
  else if (selected && choice !== 'HOLD' && scores.find(s => s.id === choice).gain <= 0) {
    verdict = 'VETO'; reason = 'The proposed trade does not improve on holding after the modeled fee.';
  }
  if (profile.desk.riskModule) {
    const model = findModel(profile.desk.riskModel ?? 'gemini', profile.desk.riskConnection);
    if (verdict === 'PASS') {
      reviewer = model.label;
      const state = { ...evidence, candidate: { id: choice, resultingInventory: selected.inventory,
        changeUsdc: selected.inventory.usdc - hold.usdc, changeWeth: selected.inventory.weth - hold.weth,
        versusHold: scores.find(score => score.id === choice).gain } };
      const questions = riskOfficerQuestions(state);
      questions.verdict.instructions = 'Review the exact simulated trade or hold against the paper balances, scores and 25% maximum size.';
      questions.evidence_match.instructions = 'Do the provided simulated inputs support this paper choice?';
      questions.execution_safe.instructions = 'Can the paper ledger apply this choice within its balances and size limit?';
      questions.policy_breach.instructions = 'Does this paper choice breach a stated paper limit?';
      try {
        const answer = await ask('risk', model, JSON.stringify(state), questions, directory);
        const review = deriveRiskVerdict({ state, answer });
        verdict = review.status === 'APPROVE' ? 'PASS' : review.status;
        reason = review.reason;
      } catch { verdict = 'ESCALATE'; reason = 'Risk Officer model unavailable.'; }
    }
  }
  reason ??= 'Paper balance and sizing checks passed.';
  report({ role: 'Risk Officer', status: verdict, detail: reviewer + ' · ' + reason });
  const inventory = verdict === 'PASS' ? selected.inventory : hold;
  const step = book.step + 1;
  const record = { step, scenario, ...(news && { news }), price, projected, choice, analyst, reviewer, verdict, reason, scores,
    filled: verdict === 'PASS' && choice !== 'HOLD', wethChange: inventory.weth - hold.weth, usdcChange: inventory.usdc - hold.usdc,
    value: value(inventory, price), versusHold: value(inventory, price) - value(book.opening, price) };
  return { ...book, id: randomUUID(), price, inventory, step, history: [...book.history.slice(-39), record] };
}

export async function readPaper(directory, revision) {
  try {
    const book = JSON.parse(await readFile(join(directory, 'paper.json'), 'utf8'));
    return book.revision === revision ? book : null;
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function savePaper(directory, book) {
  const file = join(directory, 'paper.json'), temp = file + '.' + randomUUID();
  try { await writeFile(temp, JSON.stringify(book), { mode: 0o600, flag: 'wx' }); await rename(temp, file); }
  finally { await rm(temp, { force: true }); }
}
