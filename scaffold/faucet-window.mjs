import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

export const officialFaucet = 'https://portal.hedera.com/faucet';

async function findChromium() {
  const names = process.platform === 'win32' ? ['chromium.exe'] : ['chromium', 'chromium-browser'];
  const candidates = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
    .flatMap(directory => names.map(name => join(directory, name)));
  if (process.platform === 'darwin') candidates.push('/Applications/Chromium.app/Contents/MacOS/Chromium');
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch { /* Try the next installed Chromium executable. */ }
  }
  throw new Error('Install Chromium for automatic address entry, or drag the address into the faucet in your own browser.');
}

export async function openFaucetWindow(profile) {
  if (profile.network !== 'testnet' || !/^0x[0-9a-f]{40}$/i.test(profile.agentAccount)) {
    throw new Error('Choose a Hedera testnet agent EVM address.');
  }
  const executable = await findChromium();
  const directory = await mkdtemp(join(tmpdir(), 'makermind-faucet-'));
  try {
    const extension = join(directory, 'extension');
    await mkdir(extension);
    await writeFile(join(extension, 'manifest.json'), JSON.stringify({
      manifest_version: 3, name: 'MakerMind faucet address', version: '1.0',
      content_scripts: [{ matches: [officialFaucet + '*'], js: ['recipient.js', 'fill.js'] }],
    }));
    // Bind to the selected local run. A website cannot supply the recipient.
    await writeFile(join(extension, 'recipient.js'), 'const agentAddress = ' + JSON.stringify(profile.agentAccount) + ';');
    await copyFile(new URL('./faucet-fill.js', import.meta.url), join(extension, 'fill.js'));
    const child = spawn(executable, [
      '--user-data-dir=' + join(directory, 'browser'), '--load-extension=' + extension,
      '--no-first-run', '--no-default-browser-check', '--new-window', officialFaucet,
    ], { stdio: 'ignore' });
    child.once('close', () => rm(directory, { recursive: true, force: true }).catch(() => {}));
    // Report immediate startup failures (for example, no graphical display).
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 1200);
      function failed() {
        clearTimeout(timer);
        reject(new Error('Chromium could not open a desktop window. Use the faucet link below.'));
      }
      child.once('error', failed);
      child.once('exit', failed);
    });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
