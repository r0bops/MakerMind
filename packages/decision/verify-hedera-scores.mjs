#!/usr/bin/env node
// Reproduce the deterministic Quant scores recorded in a Hedera decision.
//
//   node packages/decision/verify-hedera-scores.mjs docs/evidence/hedera-fresh-decision-2026-12-05.json
//
// The command checks the recorded scoring SHA-256 and Git commit, then re-runs
// the shared versus-hold arithmetic on every recorded candidate input. A changed
// implementation or a hand-edited score fails.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { verifyHederaScoreRecord } from './hedera-score-record.mjs';

const argument = process.argv[2] ?? new URL('../../docs/evidence/hedera-fresh-decision-2026-12-05.json', import.meta.url).pathname;
const fallback = fileURLToPath(new URL(`../../${argument}`, import.meta.url));
const path = existsSync(argument) ? argument : fallback;
const decision = JSON.parse(readFileSync(path, 'utf8'));
const report = verifyHederaScoreRecord(decision);
console.log(JSON.stringify({ ...report, decisionId: decision.decisionId ?? null, file: path, recorded: decision.quant ?? null }, null, 2));
if (!report.verified) process.exitCode = 1;
