import { it, expect } from 'vitest';
import { available, SCAN_TTL } from '@/lib/browser/scan-backup';
it('refuses expired, missing and out-of-window backups', () => {
  const now = 1000;
  const row = { image: new Blob(), expires: now + SCAN_TTL, profile: true };
  expect(available(row, now)).toBe(row);
  expect(available(row, now + SCAN_TTL - 1)).toBe(row);
  expect(available(row, now + SCAN_TTL)).toBeNull();
  expect(available(row, now - 1)).toBeNull();
  expect(available(undefined)).toBeNull();
});

it('offers private review and explicit storage for a failed photo without rendering image data', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { ScanRecovery } = await import('@/app/(app)/sessions/[id]/edit/scan-recovery');
  const html = renderToStaticMarkup(
    createElement(ScanRecovery, {
      sessionId: 'demo',
      file: new File(['private'], 'example.jpg'),
      profile: true,
      scanning: false,
      onRetry: () => {
        throw Error('unexpected retry');
      },
    }),
  );
  expect(html).toContain('View current photo');
  expect(html).toContain('24 hours');
  expect(html).not.toContain('<img');
  expect(html).not.toContain('example.jpg');
});
