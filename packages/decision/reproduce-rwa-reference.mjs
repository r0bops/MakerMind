#!/usr/bin/env node
// Read the live Robinhood TSLA reference, the Kraken USDG/USD conversion and
// the executable Uniswap v4 quote for the funded testnet position.
import { writeFileSync } from 'node:fs';
import { readRobinhoodQuote } from './robinhood-quote.mjs';
import { buildRwaCheck, readRwaMarket, rwaPolicyCases } from './rwa-reference.mjs';

const args = process.argv.slice(2);
const size = args.find((arg) => !arg.startsWith('--')) ?? '0.001';
const out = args.find((arg) => arg.startsWith('--out='))?.slice('--out='.length);
const [{ reference, equity }, quote] = await Promise.all([readRwaMarket(size), readRobinhoodQuote({ size })]);
const check = buildRwaCheck({ reference, quote });
const result = {
  generatedAt: new Date().toISOString(),
  network: { reference: 'Robinhood Chain mainnet reference (4663)', quote: 'Robinhood Chain testnet (46630)',
    mapping: 'benchmark' },
  reference,
  quote,
  check,
  cases: rwaPolicyCases({ reference, equity, quote }),
};
if (out) writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
if (!check.allowed) process.exitCode = 2;
