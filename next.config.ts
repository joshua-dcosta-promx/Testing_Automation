import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The SDK spawns the Copilot runtime from its package files; load it from node_modules.
  serverExternalPackages: ["@github/copilot-sdk"],
};

export default nextConfig;
