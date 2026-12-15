import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

const envState = vi.hoisted(() => ({ RETENTION_MONTHS: 18 }));
vi.mock('@/lib/env', () => ({ env: envState }));

import PrivacyPage from '@/app/(marketing)/privacy/page';

const text = () => renderToStaticMarkup(<PrivacyPage />).replace(/<[^>]+>/g, ' ');

it('takes the retention period from RETENTION_MONTHS', () => {
  expect(text()).toContain('18 months from the last activity on your record');
  envState.RETENTION_MONTHS = 1;
  expect(text()).toContain('1 month from the last activity');
});

it('flags the unconfirmed controller name instead of presenting it as the legal entity', () => {
  expect(text()).toContain('registered company name to be confirmed');
});

it('does not promise a consent checkbox the form does not have', () => {
  const t = text();
  expect(t).not.toMatch(/ticking the box|your consent/i);
});
