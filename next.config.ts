import type { NextConfig } from "next";
import { createBuildInfo, sourceFingerprint } from "./scripts/build-info.mjs";

export default function configure(phase: string): NextConfig {
  if(phase==="phase-production-build"&&!process.env.CRASHROOM_BUILD_INFO)throw new Error("Use npm run build to create one consistent build identity.");
  const info=process.env.CRASHROOM_BUILD_INFO?JSON.parse(process.env.CRASHROOM_BUILD_INFO):createBuildInfo(process.cwd(),"development");
  if(phase==="phase-production-build"&&info.sourceSha256!==sourceFingerprint(process.cwd()))throw new Error("Source changed during build; create a new candidate.");
  return {
  output: "standalone",
  devIndicators: false,
  turbopack: { root: process.cwd() },
  // Only public provenance is embedded. No service configuration belongs here.
  env: { CRASHROOM_BUILD_INFO: JSON.stringify(info) },
  generateBuildId: async () => info.buildId,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
  };
}
