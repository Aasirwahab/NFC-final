import { createElement, useEffect, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConnectCard } from '@/app/(app)/sessions/[id]/connect-card';
import { RepView } from '@/app/c/[code]/rep-view';
import { Button } from '@/components/ui/button';
import {
  clearCardConnection,
  pendingCardConnection,
  startCardConnection,
} from '@/lib/capture/connect-card';

vi.mock('react', { spy: true });
vi.mock('@/components/ui/button', { spy: true });
vi.mock('@/components/brand', () => ({ Wordmark: () => null }));
vi.mock('next/link', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const title = 'Aleksandra Wiśniewska-Kowalczyk';

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('hands NFC the exact lead title and clears only the matching, unexpired intent', () => {
  vi.useFakeTimers();
  startCardConnection(id, title);
  clearCardConnection(other);
  expect(pendingCardConnection()).toEqual({ id, title });
  clearCardConnection(id);
  expect(pendingCardConnection()).toBeNull();

  startCardConnection(other, 'Met 09:00 · Plant Hire Expo');
  vi.advanceTimersByTime(5 * 60_000);
  expect(pendingCardConnection()).toBeNull();
});

it('removes the NFC intent if the rep navigates away from an open Connect Card dialog', () => {
  const cleanups: (() => void)[] = [];
  vi.mocked(useEffect).mockImplementationOnce((effect) => {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  });
  renderToStaticMarkup(createElement(ConnectCard, { id, title }));
  const open = vi
    .mocked(Button)
    .mock.calls.find(([props]) => props.children === 'Connect a card')?.[0].onClick;
  open?.({} as React.MouseEvent<HTMLButtonElement>);
  expect(pendingCardConnection()).toEqual({ id, title });
  cleanups[0]?.();
  expect(pendingCardConnection()).toBeNull();
});

it('names the lead on the NFC confirmation and still requires an explicit choice', () => {
  startCardConnection(id, title);
  vi.mocked(useState).mockReturnValueOnce([pendingCardConnection(), vi.fn()]);
  const markup = renderToStaticMarkup(
    createElement(RepView, {
      resolved: { audience: 'rep', code: 'ABCDEFGH', cardStatus: 'available', session: null },
      registeredBy: 'rep',
    }),
  );
  expect(markup).toContain(`Connect card ABCDEFGH to <bdi>${title}</bdi>?`);
  expect(markup).toContain('Connect to lead');
  expect(markup).toContain('Register as a new lead');
});

it('shows the prospect as the heading when a rep scans an already assigned card', () => {
  const markup = renderToStaticMarkup(
    createElement(RepView, {
      resolved: {
        audience: 'rep',
        code: 'ABCDEFGH',
        cardStatus: 'assigned',
        session: {
          id,
          event_sequence_number: 3,
          colour_tag: 'blue',
          prospect_name: 'Alex Smith',
          prospect_company: 'Acme',
          registered_at: '2026-12-01T12:00:00Z',
          details_completed_at: null,
          enrichment_status: 'pending',
          first_viewed_at: null,
        },
      },
      registeredBy: 'rep',
    }),
  );
  expect(markup).toMatch(/<h1[^>]*>Alex Smith<\/h1>/);
  expect(markup).toContain('Card 3');
  expect(markup).not.toMatch(/<h1[^>]*>Card/);
});
