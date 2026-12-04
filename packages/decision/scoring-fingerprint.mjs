import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The Quant is code, not a model. These are the files that implement its scores.
// A decision records this digest and the Git commit, so a reviewer can re-run the
// exact implementation and detect a changed score.
export const SCORING_FILES = ['quant-scoring.mjs', 'holding-score.mjs'];

export function scoringCommitHash(commit) {
  if (!/^[a-f0-9]{40}$/.test(commit ?? '')) throw new Error('A full scoring commit is required');
  const cwd = process.env.MAKERMIND_REPO_ROOT || process.cwd();
  return scoringSourceHash((name) => execFileSync('git', ['show', `${commit}:packages/decision/${name}`], {
    cwd, stdio: ['ignore', 'pipe', 'ignore'],
  }));
}

export function scoringSourceHash(readSource) {
  const hash = createHash('sha256');
  for (const name of SCORING_FILES) {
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

export function scoringManifest() {
  return {
    version: 'quant-scoring-v1',
    files: [...SCORING_FILES],
    sha256: scoringSourceHash(),
    commit: scoringCommit(),
  };
}
