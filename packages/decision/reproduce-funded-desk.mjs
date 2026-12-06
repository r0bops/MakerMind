// Reproduce the live funded desk total from public reads. No wallet or signing is used.
//
//   node packages/decision/reproduce-funded-desk.mjs
//
// Robinhood uses MAKERMIND_RHC_RPC_URL when set. Hedera uses MAKERMIND_HEDERA_RPC_URL and
// MAKERMIND_HEDERA_MIRROR_URL when set.
import { readFundedDataSpend } from './funded-data-spend.mjs';
import { buildFundedDesk } from './funded-desk.mjs';
import { readRobinhoodPosition } from './robinhood-position.mjs';
import { readSaucerswapPosition } from './saucerswap-position.mjs';
import { readSepoliaPositionCached } from './sepolia-position.mjs';

const [robinhood, saucerswap, ethereum] = await Promise.all([
  readRobinhoodPosition(), readSaucerswapPosition(), readSepoliaPositionCached(),
]);
const fundedDesk = buildFundedDesk({ robinhood, saucerswap, ethereum, dataSpend: await readFundedDataSpend(saucerswap) });

const trimRobinhood = (position) => ({
  status: position.status,
  asOf: position.asOf,
  owner: position.owner,
  position: position.position,
  amounts: position.amounts,
  fees: position.fees,
  valuation: position.valuation,
  costs: position.costs,
  net: position.net,
  evidence: position.evidence,
  error: position.error,
});

const trimSaucerswap = (position) => ({
  status: position.status,
  asOf: position.asOf,
  owner: position.owner,
  position: position.position,
  amounts: position.amounts,
  fees: position.fees,
  opening: position.opening,
  flows: position.flows,
  valuation: position.valuation,
  costs: position.costs,
  net: position.net,
  custody: position.custody,
  evidence: position.evidence,
  error: position.error,
});

console.log(JSON.stringify({
  robinhood: trimRobinhood(robinhood),
  saucerswap: trimSaucerswap(saucerswap),
  fundedDesk,
}, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
