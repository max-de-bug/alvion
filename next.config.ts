import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

// Traders' keys are in this site's storage, so no other site's code may run in the page. The chart is in a frame
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://assets.coingecko.com",
  "font-src 'self' data:",
  // The chain's public RPCs. 127.0.0.1 is for a local test chain
  `connect-src 'self' https://rpc-gel.inkonchain.com https://rpc-gel-sepolia.inkonchain.com http://127.0.0.1:*${isDev ? " ws:" : ""}`,
  "frame-src https://www.tradingview-widget.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  experimental: {
    optimizePackageImports: ["lucide-react"],
    // Saving it froze `next dev` for over a minute on a hard disk, and a damaged one gave "Internal Server Error"
    turbopackFileSystemCacheForDev: false,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: contentSecurityPolicy },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
      ],
    },
  ],
  // Links to the old waitlist page were shared
  redirects: async () => [{ source: "/waitlist", destination: "/", permanent: false }],
};

export default nextConfig;
