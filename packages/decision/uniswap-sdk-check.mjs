#!/usr/bin/env node
// Check our Uniswap code against the official Uniswap SDKs.
//   npm run uniswap:sdk-check
// 1. Re-encode the mint of NFT 1103185 with @uniswap/v4-sdk and compare it with
//    our own encoding and with the calldata of the real transaction, read live
//    from Robinhood Chain testnet (falls back to the recorded calldata offline).
// 2. Compare our tick and amount maths with @uniswap/v3-sdk across the tick range.
import { readFileSync } from 'node:fs';
import { positionAmountsAt, sqrtRatioAtTick } from './uniswap-math.mjs';
import { sdkMintCalldata, sdkPositionAmounts, sdkSqrtRatioAtTick } from './uniswap-sdk.mjs';
import { prepareUniswapMint, robinhoodPool, robinhoodTestnetRpc } from './uniswap-v4-position.mjs';

const read = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const { terms } = read('robinhood-uniswap-mint.json');
const recorded = read('robinhood-uniswap-mint-input.json');
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

const sdk = sdkMintCalldata({ chainId: robinhoodPool.chainId, key: robinhoodPool.key, decimals: [6, 18], ...terms });
const ours = prepareUniswapMint(terms).mint.data;
let onChain = recorded.input;
let source = 'recorded calldata';
try {
  const transaction = await robinhoodTestnetRpc('eth_getTransactionByHash', [recorded.hash]);
  if (transaction?.input) { onChain = transaction.input; source = 'live testnet read'; }
} catch { /* offline: keep the recorded calldata */ }

let ticks = 0;
let tickMismatches = 0;
for (let tick = -887272; tick <= 887272; tick += 211) {
  ticks += 1;
  if (sqrtRatioAtTick(tick) !== sdkSqrtRatioAtTick(tick)) tickMismatches += 1;
}
let amounts = 0;
let amountMismatches = 0;
const { tickLower, tickUpper } = terms;
for (let tick = tickLower - 120; tick <= tickUpper + 120; tick += 60) {
  for (const roundUp of [false, true]) {
    amounts += 1;
    const mine = positionAmountsAt(terms.liquidity, sqrtRatioAtTick(tick), tickLower, tickUpper, { roundUp });
    const theirs = sdkPositionAmounts(terms.liquidity, sqrtRatioAtTick(tick), tickLower, tickUpper, { roundUp });
    if (mine.amount0 !== theirs.amount0 || mine.amount1 !== theirs.amount1) amountMismatches += 1;
  }
}
const report = {
  mint: { transaction: recorded.hash, source, sdkEqualsOurEncoding: same(sdk, ours), sdkEqualsOnChainCalldata: same(sdk, onChain) },
  tickMaths: { checked: ticks, mismatches: tickMismatches },
  amountMaths: { checked: amounts, mismatches: amountMismatches },
};
console.log(JSON.stringify(report, null, 2));
if (!report.mint.sdkEqualsOurEncoding || !report.mint.sdkEqualsOnChainCalldata || tickMismatches || amountMismatches) process.exit(1);
