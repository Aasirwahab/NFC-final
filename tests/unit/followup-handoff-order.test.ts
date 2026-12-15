import { expect, it, vi } from 'vitest';
import { handoffAfterCheck, pinnedOwnKey } from '@/lib/followup/composer';

it('opens only after a successful server hand-off and never on a conflict', async () => {
  const open = vi.fn();
  let resolve!: (value: string) => void;
  const pending = handoffAfterCheck(
    () =>
      new Promise<string>((r) => {
        resolve = r;
      }),
    open,
  );
  expect(open).not.toHaveBeenCalled();
  resolve('fresh contact');
  await pending;
  expect(open).toHaveBeenCalledWith('fresh contact');
  open.mockClear();
  await expect(handoffAfterCheck(() => Promise.reject(new Error('closed')), open)).rejects.toThrow(
    'closed',
  );
  expect(open).not.toHaveBeenCalled();
});

it('reuses the pinned own-words reminder version, including an empty email subject', () => {
  expect(pinnedOwnKey({ versionId: 'v1', channel: 'email', body: 'hello', subject: null })).toEqual(
    {
      id: 'v1',
      key: JSON.stringify(['email', 'hello', '']),
    },
  );
});

it('reuses a direct visit own-words version with its channel and subject', () => {
  const latest = { id: 'v2', channel: 'sms' as const, body: 'My words', subject: null };
  expect(pinnedOwnKey({ ...latest, versionId: latest.id })).toEqual({
    id: 'v2',
    key: JSON.stringify(['sms', 'My words', null]),
  });
});
