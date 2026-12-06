import { fileURLToPath } from 'node:url';

const scaffold = process.env.MAKERMIND_SCAFFOLD_DESK === '1';

export default {
  ...(scaffold ? { distDir: '.next/scaffold' } : {}),
  devIndicators: false,
  async redirects() {
    return [{ source: '/judge', destination: '/desk/wallet', permanent: false },
      { source: '/vault', destination: '/desk?manage=vault', permanent: false }];
  },
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  webpack(config, { isServer }) {
    if (scaffold) config.resolve.alias['./brand-fonts$'] = fileURLToPath(new URL('./app/desk/local-fonts.js', import.meta.url));
    if (!isServer) {
      config.resolve.fallback = { ...config.resolve.fallback, fs: false, net: false, tls: false, crypto: false };
    }
    return config;
  },
};
