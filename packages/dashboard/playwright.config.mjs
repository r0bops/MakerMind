import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  use: { baseURL: 'http://127.0.0.1:3107' },
  webServer: {
    env: { MAKERMIND_DESK_PUBLIC_REGISTRY: fileURLToPath(new URL('./test/fixtures/desk-registry/', import.meta.url)) },
    command: 'npm run start -- --hostname 127.0.0.1 --port 3107',
    url: 'http://127.0.0.1:3107',
    reuseExistingServer: false,
    timeout: 30000,
  },
});
