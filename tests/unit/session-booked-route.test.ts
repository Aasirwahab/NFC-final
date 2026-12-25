import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc: m.rpc, from: m.from }) }));
vi.mock('@/lib/db/server', () => ({
  getRep: async () => ({ userId: 'rep-1', confirmedEmail: 'a@b.test' }),
}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/env', () => ({
  env: { NEXT_PUBLIC_APP_URL: 'https://insignar.com', ALLOWED_ORIGINS: [] },
}));

import { DELETE, GET, POST } from '@/app/api/sessions/[id]/booked/route';
import { OFFLINE_OWNER_HEADER } from '@/lib/offline/contract';

const id = '11111111-1111-4111-8111-111111111111';
const booking = '22222222-2222-4222-8222-222222222222';
const ctx = { params: Promise.resolve({ id }) };
const same = { origin: 'https://insignar.com', 'content-type': 'application/json' };
const post = (body?: string, headers: Record<string, string> = same) =>
  POST(new Request('http://t/x', { method: 'POST', headers, body }), ctx);
const del = (query = `?booking=${booking}`, headers: Record<string, string> = same) =>
  DELETE(new Request(`http://t/x${query}`, { method: 'DELETE', headers }), ctx);

beforeEach(() => {
  m.rpc.mockReset();
  m.from.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('capture booking availability', () => {
  const lead = {
    prospect_name: 'Sarah Example',
    prospect_email: 'sarah@example.test',
    bookings: [],
  };
  const get = (owner = 'rep-1') =>
    GET(new Request('http://t/x', { headers: { [OFFLINE_OWNER_HEADER]: owner } }), ctx);
  function row(data: unknown) {
    return {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data, error: null }),
    };
  }
  it.each([null, '', 'http://example.test/book'])('skips link %s', async (booking_url) => {
    m.from.mockReturnValueOnce(row({ booking_url }));
    expect(await (await get()).json()).toEqual({ booking: null });
    expect(m.from.mock.calls).toEqual([['profiles']]);
  });
  it.each([null, { ...lead, bookings: [{ id: booking }] }])(
    'skips a missing lead or one already booked',
    async (session) => {
      m.from.mockReturnValueOnce(row({ booking_url: 'https://cal.com/rep/intro' }));
      const sessions = row(session);
      m.from.mockReturnValueOnce(sessions);
      expect(await (await get()).json()).toEqual({ booking: null });
      expect(sessions.eq.mock.calls).toEqual([
        ['id', id],
        ['user_id', 'rep-1'],
        ['status', 'active'],
      ]);
      expect(sessions.in).toHaveBeenCalledWith('bookings.status', ['confirmed', 'rescheduled']);
    },
  );
  it('returns only the details needed for the calendar and never writes a visit', async () => {
    m.from.mockReturnValueOnce(row({ booking_url: 'https://cal.com/rep/intro' }));
    m.from.mockReturnValueOnce(row({ ...lead, memorable_info: 'Private example' }));
    expect(await (await get()).json()).toEqual({
      booking: {
        name: 'Sarah Example',
        email: 'sarah@example.test',
        link: { kind: 'cal', calOrigin: 'https://cal.com', calLink: 'rep/intro' },
      },
    });
    expect(m.rpc).not.toHaveBeenCalled();
    expect((await get('another-rep')).status).toBe(401);
    expect(m.from.mock.calls).toEqual([['profiles'], ['sessions']]);
  });
});

describe('POST /api/sessions/[id]/booked', () => {
  it('marks booked as the signed-in rep, with no date', async () => {
    m.rpc.mockResolvedValue({ data: 'b-1', error: null });
    const response = await post('{}');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, bookingId: 'b-1' });
    expect(m.rpc).toHaveBeenCalledWith('mark_session_booked', {
      p_session_id: id,
      p_user_id: 'rep-1',
    });
  });

  it('accepts a date-time with an offset or Z, normalised to UTC', async () => {
    m.rpc.mockResolvedValue({ data: 'b-1', error: null });
    const soon = new Date(Date.now() + 86_400_000);
    const offset = soon.toISOString().replace('Z', '+04:00');
    expect((await post(JSON.stringify({ startsAt: offset }))).status).toBe(200);
    expect(m.rpc.mock.calls[0]![1].p_starts_at).toBe(new Date(offset).toISOString());
  });

  it('passes a valid date through as ISO', async () => {
    m.rpc.mockResolvedValue({ data: 'b-1', error: null });
    const when = new Date(Date.now() + 86_400_000).toISOString();
    await post(JSON.stringify({ startsAt: when }));
    expect(m.rpc.mock.calls[0]![1]).toMatchObject({ p_starts_at: when });
  });

  it('refuses a foreign or missing origin before the database', async () => {
    for (const headers of <Record<string, string>[]>[
      { origin: 'https://evil.example', 'content-type': 'application/json' },
      { 'content-type': 'application/json' },
    ]) {
      expect((await post('{}', headers)).status).toBe(403);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('refuses a malformed, empty, non-object or unknown-key body, and a bad or far-off date', async () => {
    for (const body of [
      undefined,
      '',
      'not json',
      '[]',
      '"x"',
      '{"startsAt":"nonsense"}',
      '{"startsAt":"2026-12-20"}',
      '{"startsAt":"2026/12/20 10:00"}',
      '{"startsAt":"2026-12-20T10:00"}',
      '{"startsAt":"Dec 20 2026"}',
      '{"startsAt":"1900-01-01T00:00:00Z"}',
      '{"startsAt":5}',
      `{"startsAt":"${'x'.repeat(50)}"}`,
      '{"other":1}',
    ]) {
      expect((await post(body)).status, String(body)).toBe(400);
    }
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('404s a session that is not theirs, and 500s a database error', async () => {
    m.rpc.mockResolvedValueOnce({ data: null, error: null });
    expect((await post('{}')).status).toBe(404);
    m.rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    expect((await post('{}')).status).toBe(500);
  });
});

describe('DELETE /api/sessions/[id]/booked', () => {
  it('undoes the named booking, and 404s one that is not a manual booking of theirs', async () => {
    m.rpc.mockResolvedValueOnce({ data: true, error: null });
    expect((await del()).status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith('unmark_session_booked', {
      p_session_id: id,
      p_user_id: 'rep-1',
      p_booking_id: booking,
    });
    m.rpc.mockResolvedValueOnce({ data: false, error: null });
    expect((await del()).status).toBe(404);
  });

  it('refuses a foreign origin and a missing or malformed booking id', async () => {
    expect((await del(`?booking=${booking}`, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await del('')).status).toBe(400);
    expect((await del('?booking=nope')).status).toBe(400);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});
