import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST as uploadPhoto, DELETE as deletePhoto } from '@/app/api/profile/photo/route';
import { PATCH as patchItem, DELETE as deleteItem } from '@/app/api/profile/showcase/[id]/route';
import { POST as addLink } from '@/app/api/profile/showcase/link/route';
import { PUT as putQuote, DELETE as deleteQuote } from '@/app/api/profile/showcase/quote/route';
import { POST as uploadItem } from '@/app/api/profile/showcase/upload/route';
import { POST as timezone } from '@/app/api/profile/timezone/route';

const db = vi.hoisted(() => ({ from: vi.fn(), storage: { from: vi.fn() } }));
const checkRateLimit = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/service', () => ({ serviceClient: () => db }));
vi.mock('@/lib/db/server', () => ({
  getRep: async () => ({ userId: 'rep', confirmedEmail: 'rep@example.test' }),
}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/security/rate-limit', () => ({ checkRateLimit }));

const id = '11111111-1111-4111-8111-111111111111';
const context = { params: Promise.resolve({ id }) };
const prefix = 'https://storage.example/avatars/';
const getPublicUrl = (path: string) => ({ data: { publicUrl: prefix + path } });
const remove = vi.fn();
const upload = vi.fn();
const dbError = { message: 'database unavailable' };

beforeEach(() => {
  vi.resetAllMocks();
  checkRateLimit.mockResolvedValue({ allowed: true });
  db.storage.from.mockReturnValue({ getPublicUrl, remove, upload });
  remove.mockResolvedValue({ error: null });
  upload.mockResolvedValue({ error: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

const routes = [
  ['POST', 'photo', uploadPhoto],
  ['DELETE', 'photo', deletePhoto],
  ['PATCH', `showcase/${id}`, patchItem],
  ['DELETE', `showcase/${id}`, deleteItem],
  ['POST', 'showcase/link', addLink],
  ['PUT', 'showcase/quote', putQuote],
  ['DELETE', 'showcase/quote', deleteQuote],
  ['POST', 'showcase/upload', uploadItem],
  ['POST', 'timezone', timezone],
] as const;

it.each(routes)('rate-limits %s /api/profile/%s before writing', async (method, path, handler) => {
  checkRateLimit.mockResolvedValue({ allowed: false, retryAfter: 12 });
  const response = await handler(
    new Request(`https://app.example/api/profile/${path}`, { method }),
    context,
  );
  expect(response.status).toBe(429);
  expect(response.headers.get('retry-after')).toBe('12');
  expect(await response.json()).toMatchObject({ error: 'rate_limited' });
  // Counted per rep (never per IP); time zone and showcase edits use the looser bucket.
  const minor = path === 'timezone' || (method === 'PATCH' && path.startsWith('showcase/'));
  expect(checkRateLimit).toHaveBeenCalledWith(minor ? 'profileMinor' : 'profile', 'rep');
  expect(db.from).not.toHaveBeenCalled();
  expect(db.storage.from).not.toHaveBeenCalled();
});

function photoDb(updateResult: { data: unknown; error: typeof dbError | null }) {
  const finishUpdate = Promise.resolve(updateResult);
  db.from.mockReturnValue({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({ data: { photo_url: prefix + 'rep/old.jpg' }, error: null }),
      }),
    }),
    update: () => ({
      eq: () => Object.assign(finishUpdate, { select: () => finishUpdate }),
    }),
  });
}

it('keeps the old photo in storage when clearing the profile row fails', async () => {
  photoDb({ data: null, error: dbError });
  const response = await deletePhoto(
    new Request('https://app.example/api/profile/photo', { method: 'DELETE' }),
  );
  expect(response.status).toBe(500);
  expect(remove).not.toHaveBeenCalled();
});

it('cleans up only the new upload and returns 500 on a failed profile update', async () => {
  photoDb({ data: null, error: dbError });
  const jpeg = new Uint8Array(20);
  jpeg.set([0xff, 0xd8, 0xff]);
  const response = await uploadPhoto(
    new Request('https://app.example/api/profile/photo', { method: 'POST', body: jpeg }),
  );
  expect(response.status).toBe(500);
  const newPath = upload.mock.calls[0]![0];
  expect(remove.mock.calls).toEqual([[[newPath]]]);
});

it.each([false, true])(
  'deletes a showcase file only after a successful row delete (success: %s)',
  async (success) => {
    const row = { storage_path: 'rep/document.pdf' };
    const finishDelete = vi.fn(async () => ({
      data: success ? row : null,
      error: success ? null : dbError,
    }));
    let deleting = false;
    const query = {
      delete: () => {
        deleting = true;
        return query;
      },
      select: () => query,
      eq: () => query,
      maybeSingle: async () => (deleting ? finishDelete() : { data: row, error: null }),
      then: (resolve: (result: unknown) => unknown) => finishDelete().then(resolve),
    };
    db.from.mockReturnValue(query);
    const response = await deleteItem(
      new Request(`https://app.example/api/profile/showcase/${id}`, { method: 'DELETE' }),
      context,
    );
    expect(response.status).toBe(success ? 200 : 500);
    if (success) {
      expect(remove).toHaveBeenCalledWith(['rep/document.pdf']);
      expect(finishDelete).toHaveBeenCalledBefore(remove);
    } else {
      expect(remove).not.toHaveBeenCalled();
    }
  },
);

it('rejects an active PDF before a showcase row or file can be created', async () => {
  const response = await uploadItem(
    new Request('https://app.example/api/profile/showcase/upload?title=Sample', {
      method: 'POST',
      body: '%PDF-1.7\n<< /OpenAction null >>\n%%EOF',
    }),
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'unsupported_file' });
  expect(db.from).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it('logs an orphaned showcase file and still succeeds when storage removal fails', async () => {
  const row = { storage_path: 'rep/document.pdf' };
  const query = {
    delete: () => query,
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: row, error: null }),
  };
  db.from.mockReturnValue(query);
  remove.mockResolvedValue({ error: { message: 'storage down' } });
  const response = await deleteItem(
    new Request(`https://app.example/api/profile/showcase/${id}`, { method: 'DELETE' }),
    context,
  );
  expect(response.status).toBe(200);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('showcase_orphan'));
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('rep/document.pdf'));
});

it('logs a failed old-photo removal and still succeeds on photo delete', async () => {
  photoDb({ data: [{ id: 'rep' }], error: null });
  remove.mockResolvedValue({ error: { message: 'storage down' } });
  const response = await deletePhoto(
    new Request('https://app.example/api/profile/photo', { method: 'DELETE' }),
  );
  expect(response.status).toBe(200);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('photo_orphan'));
});
