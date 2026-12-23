import { beforeEach, expect, it, vi } from 'vitest';
import { saveProfileAction } from '@/app/(app)/settings/actions';

const mocks = vi.hoisted(() => ({
  profile: vi.fn(),
  upsert: vi.fn(),
  checkBookingLink: vi.fn(),
}));
vi.mock('@/lib/db/server', () => ({ requireRep: async () => ({ userId: 'rep-1' }) }));
vi.mock('@/lib/booking/check', () => ({ checkBookingLink: mocks.checkBookingLink }));
vi.mock('@/lib/env', () => ({ env: { PITCH_V14_ENABLED: false } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: mocks.profile }) }),
      upsert: mocks.upsert,
    }),
  }),
}));

const save = (bookingUrl: string) => {
  const form = new FormData();
  form.set('full_name', 'Updated Name');
  form.set('booking_url', bookingUrl);
  return saveProfileAction({}, form);
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.profile.mockResolvedValue({
    data: { booking_url: 'https://legacy.example/book' },
    error: null,
  });
  mocks.checkBookingLink.mockResolvedValue('missing');
});

it.each(['https://legacy.example/book', 'https://cal.com/rep/removed'])(
  'saves a name change with unchanged booking link %s',
  async (bookingUrl) => {
    mocks.profile.mockResolvedValue({ data: { booking_url: bookingUrl }, error: null });
    expect(await save(bookingUrl)).toEqual({ saved: true });
    const [row] = mocks.upsert.mock.calls[0]!;
    expect(row).toMatchObject({ id: 'rep-1', full_name: 'Updated Name' });
    expect(row).not.toHaveProperty('booking_url');
    expect(mocks.checkBookingLink).not.toHaveBeenCalled();
  },
);

it('still rejects changed invalid or missing calendars', async () => {
  expect(await save('http://other.example/book')).toEqual({
    error: expect.stringContaining('full https link'),
  });
  expect(mocks.checkBookingLink).not.toHaveBeenCalled();
  expect(await save('https://cal.com/rep/removed')).toEqual({
    error: expect.stringContaining('does not open a page'),
  });
  expect(mocks.upsert).not.toHaveBeenCalled();
});

it('allows clearing a legacy link', async () => {
  expect(await save('')).toEqual({ saved: true });
  expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({ booking_url: null }), {
    onConflict: 'id',
  });
  expect(mocks.checkBookingLink).not.toHaveBeenCalled();
});
