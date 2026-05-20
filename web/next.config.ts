import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  transpilePackages: ['@axon/sdk'],
  experimental: {
    typedRoutes: true,
  },
};

export default config;
