import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Fail the build on lint/type errors — CI depends on this.
  eslint: { ignoreDuringBuilds: false },
  typescript: { ignoreBuildErrors: false },
  poweredByHeader: false,
};

export default nextConfig;
