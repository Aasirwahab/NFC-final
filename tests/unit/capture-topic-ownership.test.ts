import { afterEach, expect, it, vi } from 'vitest';
import { cacheCaptureTopics, captureTopics } from '@/lib/capture/phone-owner';
import { readFileSync } from 'node:fs';

afterEach(() => vi.unstubAllGlobals());

it('clears a previous owner’s topic caches even without a remembered capture identity', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i],
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
  cacheCaptureTopics('first', ['Hiring']);
  cacheCaptureTopics('first', ['Hiring'], 'event');
  cacheCaptureTopics('second', ['Fleet']);
  expect(captureTopics('second')).toEqual(['Fleet']);
  expect(captureTopics('first')).toEqual([]);
  expect(captureTopics('first', 'event')).toEqual([]);
});

it('keeps a lead edit out of the capture topic cache', () => {
  expect(readFileSync('app/(app)/sessions/[id]/edit/details-form.tsx', 'utf8')).not.toContain(
    'cacheCaptureTopics',
  );
});
