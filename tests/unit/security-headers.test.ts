import { describe, expect, it } from 'vitest';
import { unstable_getResponseFromNextConfig } from 'next/experimental/testing/server';
import nextConfig from '../../next.config';

async function allHeaders() {
  const rules = await nextConfig.headers!();
  const rule = rules.find((r) => r.source === '/:path*');
  expect(rule).toBeDefined();
  return Object.fromEntries(rule!.headers.map((h) => [h.key, h.value]));
}

describe('next.config security headers', () => {
  it('sets the required headers on every path', async () => {
    const h = await allHeaders();
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(h['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains');
    expect(h['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=()');
  });

  it('keeps the full CSP report-only and lets the Cal.com embed frame load', async () => {
    const h = await allHeaders();
    const report = h['Content-Security-Policy-Report-Only'];
    expect(report).toContain("script-src 'self'");
    expect(report).toContain('https://cal.com');
    expect(report).toMatch(/frame-src [^;]*https:\/\/cal\.com/);
    expect(report).toMatch(/script-src [^;]*https:\/\/app\.cal\.com/);
    expect(report).toMatch(/frame-src [^;]*https:\/\/app\.cal\.com/);
    // Enforced: only the non-script directives; script-src, frame-src and connect-src stay report-only.
    expect(h['Content-Security-Policy']).toBe(
      "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    );
    expect(h['Content-Security-Policy']).not.toMatch(
      /script-src|frame-src|connect-src|default-src/,
    );
  });

  it('does not send an X-Powered-By header', () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
it('allows the Cal frame on documents that can reach capture through client navigation', async () => {
  const capture = [
    '/dashboard',
    '/sessions/sample/edit',
    '/people',
    '/settings/follow-up',
    '/events/sample/results',
    '/cards',
    '/autopilot',
    '/welcome/practice',
    '/sign-in',
    '/sign-up',
    '/update-password',
    '/forgot-password',
    '/confirm-email',
    '/awaiting-approval',
    '/ops',
    '/ops/access',
    '/ops/cards/sample',
    '/ops/batches/sample/print',
    '/',
    '/insignar/transcript',
    '/vs/digital-business-cards',
  ];
  const other = [
    '/privacy',
    '/how-it-works',
    '/facts',
    '/help',
    '/terms',
    '/c/sample',
    '/sample-follow-up',
    '/u/sample',
    '/api/sessions/sample/booked',
    '/ops/cards/sample/written',
  ];
  await Promise.all(
    [...capture, ...other].map(async (path) => {
      const result = await unstable_getResponseFromNextConfig({
        nextConfig,
        url: 'https://insignar.example.test' + path,
      });
      const policy = result.headers.get('Content-Security-Policy');
      expect(policy, path).toContain("frame-ancestors 'none'");
      const frame = policy?.split('; ').find((directive) => directive.startsWith('frame-src'));
      expect(frame, path).toBe(
        capture.includes(path) ? 'frame-src https://app.cal.com' : undefined,
      );
    }),
  );
});
it('scopes the microphone exception to rep pages after the default deny rule', async () => {
  const rules = await nextConfig.headers!();
  const policies = rules.filter((r) => r.headers.some((h) => h.key === 'Permissions-Policy'));
  expect(policies.map((r) => r.source)).toEqual([
    '/:path*',
    '/',
    '/:entry(sign-in|sign-up|update-password|forgot-password|confirm-email|awaiting-approval|ops|insignar|privacy|how-it-works|facts|vs)/:path*',
    '/:rep(dashboard|sessions|people|settings|events|cards|autopilot|welcome|join)/:path*',
  ]);
  expect(policies[1]?.headers[0]?.value).toContain('microphone=(self)');
});
it('crosses the document policy boundary when entering or leaving the prospect sample', async () => {
  const { readFileSync } = await import('node:fs');
  for (const file of [
    'app/(landing)/insignar/page.tsx',
    'components/insignar/workflow-demo.tsx',
    'app/sample-follow-up/page.tsx',
  ]) {
    expect(readFileSync(file, 'utf8')).not.toMatch(
      /<Link\b[^>]*href=\{?["`]\/(?:sample-follow-up|#recipient)/,
    );
  }
});
it('leaves a prospect card document before entering sign-in or Capture', async () => {
  const { readFileSync } = await import('node:fs');
  for (const page of ['rep-view', 'rep-sign-in-link']) {
    const source = readFileSync('app/c/[code]/' + page + '.tsx', 'utf8');
    expect(source).not.toMatch(/<Link\b|router\.replace/);
  }
});
