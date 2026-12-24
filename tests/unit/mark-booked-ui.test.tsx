import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
// Render as the browser would: the client snapshot, not the server's empty one.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  };
});
vi.mock('@/lib/http/client', () => ({ apiSend: vi.fn() }));

import { MarkBooked } from '@/app/(app)/sessions/[id]/edit/mark-booked';

const id = '11111111-1111-4111-8111-111111111111';

it('offers Mark as booked with an optional time when the lead is not booked', () => {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValueOnce({
    timeZone: 'UTC',
  } as Intl.ResolvedDateTimeFormatOptions);
  const markup = renderToStaticMarkup(<MarkBooked sessionId={id} booked={null} />);
  expect(markup).toContain('Mark as booked');
  expect(markup).toContain('When (optional)');
  expect(markup).not.toContain('Undo');
});

it('keeps a manual booking and Undo on one compact line', () => {
  const manual = renderToStaticMarkup(
    <MarkBooked
      sessionId={id}
      booked={{ id: 'b', label: 'time in your calendar', manual: true }}
    />,
  );
  expect(manual).toContain('role="status" title="Booked · time in your calendar">Booked</p>');
  expect(manual).not.toContain('flex-wrap');
  expect(manual).toContain('Undo');
  const cal = renderToStaticMarkup(
    <MarkBooked sessionId={id} booked={{ id: 'c', label: 'Tue 8 Dec', manual: false }} />,
  );
  expect(cal).toContain('Booked · Tue 8 Dec');
  expect(cal).not.toContain('Undo');
});

it('names the browser time zone the time is read in, whatever the profile zone is', () => {
  const zone = vi
    .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
    .mockReturnValue({ timeZone: 'Asia/Dubai' } as Intl.ResolvedDateTimeFormatOptions);
  const markup = renderToStaticMarkup(<MarkBooked sessionId={id} booked={null} />);
  zone.mockRestore();
  expect(markup).toContain('Your time (Asia/Dubai)');
});
