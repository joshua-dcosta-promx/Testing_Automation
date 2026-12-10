import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // These packages spawn child processes from their package files; load them from node_modules.
  serverExternalPackages: ["@github/copilot-sdk", "@modelcontextprotocol/sdk", "playwright-core"],
};

export default nextConfig;
