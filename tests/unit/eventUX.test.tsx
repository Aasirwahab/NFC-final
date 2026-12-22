import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/http/client', () => ({ apiSend: vi.fn() }));

import {
  EventForm,
  eventReadiness,
  localDay,
  runOnce,
  type EventDraft,
} from '@/app/(app)/events/new/event-form';

const blank: EventDraft = {
  name: '',
  date: '',
  location: '',
  target: '',
  niches: [{ name: '', problems: [''] }],
};

describe('eventReadiness', () => {
  it('names what blocks creation', () => {
    const r = eventReadiness(blank, '2026-12-18');
    expect(r.ready).toBe(false);
    expect(r.missing).toEqual(['event name', 'date']);
  });

  it('is ready with name and date, listing blank optional details', () => {
    const r = eventReadiness({ ...blank, name: ' Expo ', date: '2026-12-20' }, '2026-12-18');
    expect(r.ready).toBe(true);
    expect(r.blankOptional).toEqual(['location', 'card goal', 'niches']);
    expect(r.pastDate).toBe(false);
  });

  it('treats a whitespace name as missing', () => {
    expect(eventReadiness({ ...blank, name: '   ', date: '2026-12-20' }).missing).toEqual([
      'event name',
    ]);
  });

  it('flags a past date but still allows it', () => {
    const r = eventReadiness({ ...blank, name: 'Expo', date: '2026-12-01' }, '2026-12-18');
    expect(r.pastDate).toBe(true);
    expect(r.ready).toBe(true);
  });

  it('does not flag today', () => {
    expect(eventReadiness({ ...blank, name: 'E', date: '2026-12-18' }, '2026-12-18').pastDate).toBe(
      false,
    );
  });

  it('clears blank optional details once filled', () => {
    const r = eventReadiness({
      name: 'Expo',
      date: '2026-12-20',
      location: 'NEC',
      target: '20',
      niches: [{ name: 'plant hire', problems: [] }],
    });
    expect(r.blankOptional).toEqual([]);
  });
});

describe('localDay', () => {
  it('formats a local date as YYYY-MM-DD', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
  });
});

describe('runOnce', () => {
  it('ignores a second submit while the first is in flight', async () => {
    const lock = { current: false };
    let finish!: () => void;
    const task = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));

    const first = runOnce(lock, task);
    const second = await runOnce(lock, task);
    expect(second).toBe(false);
    expect(task).toHaveBeenCalledTimes(1);

    finish();
    expect(await first).toBe(true);
    // Still locked after success: the form is navigating away.
    expect(await runOnce(lock, task)).toBe(false);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('releases the lock on failure so the rep can retry', async () => {
    const lock = { current: false };
    await expect(runOnce(lock, () => Promise.reject(new Error('offline')))).rejects.toThrow(
      'offline',
    );
    expect(lock.current).toBe(false);
    const retry = vi.fn(async () => {});
    expect(await runOnce(lock, retry)).toBe(true);
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe('EventForm readiness UI', () => {
  it('keeps the date required, optional setup folded and submit disabled when empty', () => {
    const markup = renderToStaticMarkup(<EventForm />).replace(/<!-- -->/g, '');
    expect(markup).toMatch(/<input(?=[^>]*type="date")(?=[^>]*required="")/);
    expect(markup).toContain('Add the event name and date to continue.');
    expect(markup).toMatch(/<details[^>]*><summary>More: card goal and niches<\/summary>/);
    expect(markup).toMatch(/<button(?=[^>]*type="submit")(?=[^>]*disabled="")/);
    expect(markup).toContain('aria-live="polite"');
  });
});
