import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The Quant is code, not a model. These are the files that implement its scores.
// A decision records this digest and the Git commit, so a reviewer can re-run the
// exact implementation and detect a changed score.
export const SCORING_FILES = ['quant-scoring.mjs', 'holding-score.mjs'];

export function scoringSourceHash() {
  const hash = createHash('sha256');
  for (const name of SCORING_FILES) {
    const body = readFileSync(new URL(`./${name}`, import.meta.url));
    hash.update(`${name}\0${body.length}\0`, 'utf8');
    hash.update(body);
  }
  return hash.digest('hex');
}

export function scoringCommit() {
  if (process.env.MAKERMIND_GIT_COMMIT) return process.env.MAKERMIND_GIT_COMMIT;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

export function scoringManifest() {
  return {
    version: 'quant-scoring-v1',
    files: [...SCORING_FILES],
    sha256: scoringSourceHash(),
    commit: scoringCommit(),
  };
}
