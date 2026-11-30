import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // better-sqlite3 is a native module: it must be required at runtime
  // from node_modules (where its prebuilt binary lives), never bundled
  // by webpack. Bundled, its binding loader computes the prebuild path
  // from the bundle's __dirname and fails with "Cannot find module
  // .../build/Release/better_sqlite3.node" (proven by two E2E runs +
  // a production smoke test, 2026-11-30). `serverExternalPackages`
  // alone did NOT externalize it in Next 15.5.29, so the webpack
  // externals entry below forces it; better-sqlite3 is also a direct
  // dependency of this app so Node resolves the runtime require.
  serverExternalPackages: ['better-sqlite3'],
  webpack: (config, { isServer }) => {
    if (isServer) {
      config.externals.push('better-sqlite3');
    }
    return config;
  },
};

export default nextConfig;
