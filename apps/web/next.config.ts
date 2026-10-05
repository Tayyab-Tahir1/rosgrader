import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { NextConfig } from "next";

/** Short sha of the checkout being built; empty when there is no git (e.g. a tarball). */
function gitSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

// Content-Security-Policy is set per request (with a nonce) in src/proxy.ts.
const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_APP_VERSION: version, NEXT_PUBLIC_GIT_SHA: gitSha() },
  devIndicators: false,
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/invite/:token*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
      { source: "/password/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
      { source: "/login", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
    ];
  },
};

export default nextConfig;
