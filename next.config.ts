import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV === 'development';

/**
 * Report-only: observe violations before enforcing. Next injects inline
 * scripts, so 'unsafe-inline' is needed until nonces are in place.
 */
const cspReportOnly = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://cal.com https://app.cal.com${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline' https://cal.com https://app.cal.com",
  "img-src 'self' blob: data: https:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://cal.com https://app.cal.com https://api.cal.com",
  'frame-src https://cal.com https://app.cal.com',
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Enforced: the directives that cannot break Next's inline scripts, the Cal.com embed
 * (an iframe and scripts, governed by script-src/frame-src, which stay report-only) or
 * Supabase (connect-src, also report-only). Our forms post to our own origin.
 */
const cspEnforced = [
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy', value: cspEnforced },
  { key: 'Content-Security-Policy-Report-Only', value: cspReportOnly },
];

const nextConfig: NextConfig = {
  // Do not advertise the framework in an X-Powered-By header.
  poweredByHeader: false,

  logging: {
    incomingRequests: {
      ignore: [
        /^\/api\/setup-agent\//,
        /^\/api\/autopilot\/mailbox\/(?:google|microsoft)\/callback(?=[/?]|$)/,
        /^\/(?:u|join|report|api\/autopilot\/unsubscribe)\//,
      ],
    },
  },

  outputFileTracingIncludes: {
    '/ops': ['./app/[(]ops[)]/ops/event-check-card.jpg'],
  },

  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      // A client-side sign-in retains the policy of the original document.
      ...[
        '/',
        '/:entry(sign-in|sign-up|update-password|forgot-password|confirm-email|awaiting-approval|ops|insignar|privacy|how-it-works|facts|vs)/:path*',
      ].map((source) => ({
        source,
        headers: [
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
        ],
      })),
      {
        source: '/:rep(dashboard|sessions|people|settings|events|cards)/:path*',
        headers: [
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
        ],
      },
      // The address of these two is the key to them.
      {
        source: '/:private(join|report)/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
    ];
  },

  // The new landing page is the front door; the old home page is gone.
  async rewrites() {
    return {
      beforeFiles: [{ source: '/', destination: '/insignar' }],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
