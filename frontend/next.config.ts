import type { NextConfig } from "next";
import { withBotId } from "botid/next/config";

const backend = (process.env.API_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");
const onVercel = process.env.VERCEL === "1";
const remoteApi = Boolean(process.env.API_URL && !/localhost|127\.0\.0\.1/.test(process.env.API_URL));

const securityHeaders = [
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://cdn.jsdelivr.net https://analytics.marksiazon.dev",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' https://cdn.jsdelivr.net https://storage.googleapis.com https://huggingface.co https://*.huggingface.co https://*.hf.co https://analytics.marksiazon.dev",
      "worker-src 'self' blob:",
      "media-src 'self' blob: data:",
      "form-action 'self'",
    ].join("; "),
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(self), microphone=(), geolocation=()",
  },
];

const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
  async rewrites() {
    if (onVercel && !remoteApi) {
      return [];
    }
    return [
      {
        source: "/api/:path*",
        destination: `${backend}/:path*`,
      },
    ];
  },
};

export default withBotId(nextConfig);
