import { createHash, randomBytes } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

// Only the opaque token grants access. The digest on disk can be used as a local CLI path.
const sessionsRoot = '.makermind/browsers';
const active = new Map();

export async function browserSession(request, response, cookieName, create) {
  const prefix = cookieName + '=';
  const value = (request.headers.cookie || '').split(';').map(item => item.trim())
    .find(item => item.startsWith(prefix))?.slice(prefix.length);
  const directoryFor = token => join(sessionsRoot, createHash('sha256').update(token).digest('hex'));
  let directory;
  if (value && /^[a-f0-9]{64}$/.test(value)) {
    directory = directoryFor(value);
    if (active.has(directory)) return active.get(directory);
    try {
      if (!(await stat(directory)).isDirectory()) directory = null;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      directory = null;
    }
  }
  if (!directory) {
    if (!create) return { directory: null };
    const token = randomBytes(32).toString('hex');
    directory = directoryFor(token);
    await mkdir(sessionsRoot, { recursive: true, mode: 0o700 });
    await mkdir(directory, { mode: 0o700 });
    response.setHeader('Set-Cookie', cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000');
  }
  if (!active.has(directory)) active.set(directory, { directory, saving: false, latestRun: null, deskRun: null });
  return active.get(directory);
}
