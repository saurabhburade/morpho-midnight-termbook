import { fileURLToPath } from "node:url";

/** @type {import('next').NextConfig} */
const config = {
  agentRules: false,
  experimental: { agentUpgrade: false },
  turbopack: { root: fileURLToPath(new URL("../..", import.meta.url)) },
  watchOptions: { pollIntervalMs: 300 },
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  env: {
    NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID:
      process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??
      process.env.VITE_WALLETCONNECT_PROJECT_ID ??
      process.env.WALLETCONNECT_PROJECT_ID ??
      "",
  },
};

export default config;
