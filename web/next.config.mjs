/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
  output: 'standalone',
  transpilePackages: ['@axon/sdk'],
  experimental: {
    typedRoutes: true,
  },
};

export default config;
