import type { NextConfig } from "next";

// Only origin allowed to frame the token-protected display route. AbleSign's documented
// browser/Chrome web player runs at https://player.ablesign.tv (www.ablesign.tv/digital-signage/web-player/).
const DISPLAY_FRAME_ANCESTOR = "https://player.ablesign.tv";

// Single CSP definition: the display route differs ONLY in frame-ancestors.
const contentSecurityPolicy = (frameAncestors: string) =>
  `default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors ${frameAncestors}; object-src 'none'; base-uri 'self';`;

const commonHeaders = (referrerPolicy: string) => [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: referrerPolicy },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const nextConfig: NextConfig = {
  // Dev-only request logging would print the display token (?token=...); skip that route.
  logging: {
    incomingRequests: {
      ignore: [/^\/display\/workshop/],
    },
  },
  async headers() {
    return [
      {
        // Every route EXCEPT the exact display route: unchanged, never embeddable.
        source: '/:path((?!display/workshop$).*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          ...commonHeaders('strict-origin-when-cross-origin'),
          { key: 'Content-Security-Policy', value: contentSecurityPolicy("'none'") },
        ],
      },
      {
        // Token-protected display, exact path only: embeddable solely by the AbleSign player.
        // No X-Frame-Options here (it cannot name an origin; DENY/SAMEORIGIN would block the player).
        // Never cache, never leak the token via Referer.
        source: '/display/workshop',
        headers: [
          ...commonHeaders('no-referrer'),
          { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate' },
          { key: 'Content-Security-Policy', value: contentSecurityPolicy(DISPLAY_FRAME_ANCESTOR) },
        ],
      },
    ];
  },
};

export default nextConfig;
