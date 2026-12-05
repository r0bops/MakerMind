import { fileURLToPath } from 'node:url';

export default {
  devIndicators: false,
  async redirects() {
    return [{ source: '/judge', destination: '/desk/wallet', permanent: false },
      { source: '/vault', destination: '/desk?manage=vault', permanent: false }];
  },
  outputFileTracingRoot: fileURLToPath(new URL('../../', import.meta.url)),
  webpack(config, { isServer }) {
    if (!isServer) {
      config.resolve.fallback = { ...config.resolve.fallback, fs: false, net: false, tls: false, crypto: false };
    }
    return config;
  },
};
