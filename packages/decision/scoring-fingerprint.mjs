import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The Quant is code, not a model. These are the files that implement its scores.
// A decision records this digest and the Git commit, so a reviewer can re-run the
// exact implementation and detect a changed score.
export const SCORING_FILES = ['quant-scoring.mjs', 'holding-score.mjs'];

const reductionFiles = [...SCORING_FILES, 'hedera-decision-score.mjs', 'evaluate-funded-position.mjs', 'pool-price.mjs', 'uniswap-math.mjs'];
function filesFor(version) {
  if (version === 'quant-scoring-v2') return reductionFiles;
  if (version === 'quant-scoring-v1') return SCORING_FILES;
  throw new Error('Unsupported Quant scoring version');
}
export function scoringCommitHash(commit, version = 'quant-scoring-v1') {
  if (!/^[a-f0-9]{40}$/.test(commit ?? '')) throw new Error('A full scoring commit is required');
  const cwd = process.env.MAKERMIND_REPO_ROOT || process.cwd();
  return scoringSourceHash((name) => execFileSync('git', ['show', `${commit}:packages/decision/${name}`], {
    cwd, stdio: ['ignore', 'pipe', 'ignore'],
  }), version);
}

export function scoringSourceHash(readSource, version = 'quant-scoring-v1') {
  const hash = createHash('sha256');
  for (const name of filesFor(version)) {
    const body = readSource ? readSource(name) : readWorkingSource(name);
    hash.update(`${name}\0${body.length}\0`, 'utf8');
    hash.update(body);
  }
  return hash.digest('hex');
}

function readWorkingSource(name) {
  const candidates = [join(process.cwd(), name), join(process.cwd(), '..', 'decision', name),
    join(process.cwd(), 'packages', 'decision', name), join(process.env.MAKERMIND_DECISION_ROOT ?? '', name)];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`Scoring source ${name} was not found`);
  return readFileSync(path);
}

export function scoringCommit() {
  if (process.env.MAKERMIND_GIT_COMMIT) return process.env.MAKERMIND_GIT_COMMIT;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: process.env.MAKERMIND_REPO_ROOT || process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

export function scoringManifest(version = 'quant-scoring-v1') {
  return {
    version,
    files: [...filesFor(version)],
    sha256: scoringSourceHash(undefined, version),
    commit: scoringCommit(),
  };
}
