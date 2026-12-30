import type { NextConfig } from "next";
import { securityHeaders } from "./lib/security-headers";

const config: NextConfig = {
  reactStrictMode: true,
  // Do not advertise the framework on responses (hardening; found by the nightly safety check).
  poweredByHeader: false,
  transpilePackages: ["@laf/graph"],
  async headers() {
    const env = {
      dev: process.env.NODE_ENV !== "production",
      // https-only upgrade: real deployments only. VERCEL is set on Vercel builds/runtime; plain
      // `next start` over http (local e2e) has no VERCEL, so it must not upgrade to https.
      upgradeInsecure: process.env.NODE_ENV === "production" && !!process.env.VERCEL,
      sentryDsns: [process.env.NEXT_PUBLIC_SENTRY_DSN, process.env.SENTRY_DSN],
    };
    // The later rule wins for the same header key: /t pages (only) get img-src https: for tenant logos (T-152).
    return [
      { source: "/:path*", headers: securityHeaders(env) },
      { source: "/t/:path*", headers: securityHeaders(env, "tenant") },
    ];
  },
};

export default config;
