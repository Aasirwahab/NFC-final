import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { afterRemoval } from '@/app/c/[code]/remove-details';
import { RemovedCard } from '@/app/c/[code]/removed-card';

it('covers the prospect page only when the session was removed or hidden', () => {
  expect(afterRemoval(true, 'session')).toEqual({ step: 'done', refresh: false });
  expect(afterRemoval(true, 'pending')).toEqual({ step: 'pending', refresh: false });
  // A withdrawn request leaves the page: refresh it so the request pill goes.
  expect(afterRemoval(true, 'request')).toEqual({ step: 'request_done', refresh: true });
  // Shared details on the rep's portfolio: the portfolio stays, a line confirms.
  expect(afterRemoval(true, 'lead')).toEqual({ step: 'lead_done', refresh: false });
  expect(afterRemoval(false, undefined)).toEqual({ step: 'unproven', refresh: false });
});

it('gives the confirmation heading an id and makes it focusable for the modal', () => {
  const html = renderToStaticMarkup(<RemovedCard note="Gone." headingId="h1" />);
  expect(html).toContain('id="h1"');
  expect(html).toContain('tabindex="-1"');
  expect(html).toContain('Gone.');
});

it('uses a modal dialog, not a painted-over layer, and matches the dark ground', () => {
  const source = readFileSync('app/c/[code]/remove-details.tsx', 'utf8');
  expect(source).toContain('showModal()');
  expect(source).not.toContain('createPortal');
  const css = readFileSync('app/ui-slice.module.css', 'utf8');
  const dark = css.slice(css.indexOf('@media (prefers-color-scheme: dark)'));
  expect(dark).toMatch(/\.removedModal,\s*\.removedModal::backdrop \{\s*background: #0d111b;/);
});
