import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A malformed [id] used to reach Postgres, which answers 22P02, which became a 500.
 * Every one of these routes now answers 404 before touching the database; the db
 * client throws if anything does.
 */

const rpc = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db/service', () => ({
  serviceClient: () => {
    throw new Error('the database must not be touched for a malformed id');
  },
}));
vi.mock('@/lib/db/server', () => ({
  getRep: async () => ({ userId: 'u', confirmedEmail: 'a@b.test' }),
}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_APP_URL: 'https://t.test' } }));
vi.mock('@/lib/security/rate-limit', () => ({}));
vi.mock('@/lib/security/budget', () => ({}));
vi.mock('@/lib/jobs/kick', () => ({ kickWorkers: async () => ({}) }));

import { DELETE as sessionDelete } from '@/app/api/sessions/[id]/route';
import { POST as voidPost } from '@/app/api/sessions/[id]/void/route';
import { POST as releasePost } from '@/app/api/sessions/[id]/release/route';
import { POST as bookedPost, DELETE as bookedDelete } from '@/app/api/sessions/[id]/booked/route';
import { POST as sentPost } from '@/app/api/sessions/[id]/followup/sent/route';
import { PUT as pitchPut, DELETE as pitchDelete } from '@/app/api/sessions/[id]/pitch/route';
import { POST as approvePost } from '@/app/api/sessions/[id]/pitch/approve/route';
import { POST as ratingPost } from '@/app/api/sessions/[id]/pitch/rating/route';
import { GET as eventExport } from '@/app/api/events/[id]/export/route';
import { GET as batchExport } from '@/app/api/cards/batch/[id]/export/route';
import { GET as sessions } from '@/app/api/sessions/route';
import { isUuid } from '@/lib/domain/ids';

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string) =>
  new Request('http://t/x', {
    method,
    headers: { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : '{}',
  });

const routes: [string, (r: Request, c: ReturnType<typeof ctx>) => Promise<Response>, string][] = [
  ['DELETE session', sessionDelete as never, 'DELETE'],
  ['void', voidPost as never, 'POST'],
  ['release', releasePost as never, 'POST'],
  ['followup sent', sentPost as never, 'POST'],
  ['mark booked', bookedPost as never, 'POST'],
  ['unmark booked', bookedDelete as never, 'DELETE'],
  ['pitch PUT', pitchPut as never, 'PUT'],
  ['pitch DELETE', pitchDelete as never, 'DELETE'],
  ['pitch approve', approvePost as never, 'POST'],
  ['pitch rating', ratingPost as never, 'POST'],
  ['event export', eventExport as never, 'GET'],
  ['batch export', batchExport as never, 'GET'],
];

beforeEach(() => rpc.mockReset());

it.each(['bad-id', ''])(
  'rejects the non-UUID event filter %j before querying sessions',
  async (id) => {
    const response = await sessions(new Request(`http://t/api/sessions?event=${id}`));
    expect(response.status).toBe(400);
  },
);

describe('[id] route segments', () => {
  it.each(routes)('%s answers 404 for a non-uuid id', async (_name, handler, method) => {
    for (const id of ['not-a-uuid', '123', "1'; drop table sessions;--"]) {
      const response = await handler(req(method), ctx(id));
      expect(response.status, id).toBe(404);
      expect(await response.json()).toEqual({ error: 'not_found' });
    }
  });

  it('accepts any well-formed uuid, as Postgres does', () => {
    expect(isUuid('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(isUuid('AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA')).toBe(true);
    expect(isUuid('11111111-1111-4111-8111-11111111111')).toBe(false);
    expect(isUuid('')).toBe(false);
  });
});
