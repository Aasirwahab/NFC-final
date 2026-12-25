import { afterEach, expect, it, vi } from 'vitest';
import { browserTiming } from '@/lib/telemetry/client';
import { withRep } from '@/lib/api';
import { requestTiming, timed, withTiming } from '@/lib/telemetry/server';
import { POST } from '@/app/api/telemetry/timing/route';

const settings = vi.hoisted(() => ({ enabled: true, allowed: true, now: 0, status: 200 }));
vi.mock('@/lib/env', () => ({
  env: {
    get TIMINGS_ENABLED() {
      return settings.enabled;
    },
  },
}));
vi.mock('@/lib/db/server', () => ({
  getRep: async () => {
    settings.now += 4;
    return settings.status === 401 ? null : { userId: 'fictional-rep' };
  },
}));
vi.mock('@/lib/auth/approval', () => ({
  repMayUseApp: async () => {
    settings.now += 3;
    return settings.status === 503 ? null : settings.status !== 403;
  },
}));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: settings.allowed }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  settings.enabled = true;
  settings.now = 0;
  settings.status = 200;
  settings.allowed = true;
});

it('logs one line containing only fixed labels, finite durations and the response status', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const response = new Response('private response', { status: 422 });
  let now = 0;
  const actual = await withTiming(
    true,
    'scan',
    async (timer) => {
      timer?.step('body');
      now = 5;
      timer?.step('fictional-person@example.example' as 'vision');
      timer?.step('vision');
      now = Infinity;
      timer?.step('budget');
      now = 8;
      return response;
    },
    () => now,
  );
  expect(actual).toBe(response);
  expect(log.mock.calls).toHaveLength(1);
  expect(JSON.parse(log.mock.calls[0]![0])).toEqual({
    event: 'timing',
    journey: 'scan',
    steps: { body: 5 },
    total: 8,
    outcome: 422,
  });
});

it('preserves the thrown error even if timing or logging fails', async () => {
  const error = new Error('private');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {
    throw new Error();
  });
  const work = async () => {
    throw error;
  };
  await expect(withTiming(true, 'save', work)).rejects.toBe(error);
  expect(log).toHaveBeenCalledOnce();
  await expect(
    withTiming(true, 'save', work, () => {
      throw new Error();
    }),
  ).rejects.toBe(error);
});

it('does not read the clock or log with the switch off', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const clock = vi.fn();
  await withTiming(false, 'save', async () => new Response(), clock);
  expect(clock).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
});

const scan = {
  journey: 'scan',
  steps: { qr_read: 2, shrink: 3, upload_wait: 5 },
  total: 10,
  outcome: 'ok',
};
const post = (body: unknown) =>
  POST(
    new Request('http://localhost/api/telemetry/timing', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  );

it('accepts timing only with the switch on and within the rate limit', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  settings.enabled = false;
  expect((await post(scan)).status).toBe(404);
  settings.enabled = true;
  settings.allowed = false;
  expect((await post(scan)).status).toBe(429);
  settings.allowed = true;
  expect((await post(scan)).status).toBe(204);
  expect(log.mock.calls).toHaveLength(1);
  expect(JSON.parse(log.mock.calls[0]![0])).toEqual({ event: 'timing', ...scan, source: 'client' });
});

it('rejects personal strings, unknown keys and out-of-range durations before logging', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  for (const body of [
    { ...scan, name: 'Fictional Person' },
    { ...scan, outcome: 'fictional@example.example' },
    { ...scan, steps: { qr_read: 'fictional@example.example' } },
    { ...scan, steps: { 'fictional@example.example': 1 } },
    { ...scan, total: 120001 },
    { ...scan, journey: 'linkedin_lookup' },
    { ...scan, journey: 'save' },
  ])
    expect((await post(body)).status).toBe(400);
  expect((await post({ padding: 'x'.repeat(2048) })).status).toBe(413);
  expect(log).not.toHaveBeenCalled();
});

it('sends only browser durations when enabled and excludes time after a step ended', async () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const beacon = vi.fn<(path: string, body: Blob) => boolean>(() => true);
  vi.stubGlobal('navigator', { sendBeacon: beacon });
  browserTiming(false, 'scan')?.finish('ok');
  expect(beacon).not.toHaveBeenCalled();

  const timing = browserTiming(true, 'scan');
  timing?.step('qr_read');
  now = 3;
  timing?.endStep();
  now = 8;
  timing?.finish('ok');
  expect(beacon).toHaveBeenCalledOnce();
  const [path, body] = beacon.mock.calls[0]!;
  expect(path).toBe('/api/telemetry/timing');
  expect(JSON.parse(await body.text())).toEqual({
    journey: 'scan',
    total: 8,
    steps: { qr_read: 3 },
    outcome: 'ok',
  });
});

it.each([401, 403, 503])(
  'logs auth time and status %i when withRep refuses a request',
  async (status) => {
    settings.status = status;
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(performance, 'now').mockImplementation(() => settings.now);
    const route = timed(
      'scan',
      withRep(async () => new Response(null, { status: 204 })),
    );

    const response = await route(new Request('http://localhost/api/capture/card'));
    expect(response.status).toBe(status);
    expect(log).toHaveBeenCalledOnce();
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({
      steps: { auth: status === 401 ? 4 : 7 },
      outcome: status,
    });
  },
);

it('ends auth at handler entry and passes route params through', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(performance, 'now').mockImplementation(() => settings.now);
  const route = timed(
    'save',
    withRep(async (_rep, _request, context: { params: Promise<{ id: string }> }) => {
      const timer = requestTiming();
      settings.now += 2;
      timer?.step('save');
      settings.now += 9;
      return new Response((await context.params).id);
    }),
  );
  const response = await route(new Request('http://localhost/api/sessions/fictional'), {
    params: Promise.resolve({ id: 'fictional' }),
  });
  expect(await response.text()).toBe('fictional');
  expect(JSON.parse(log.mock.calls[0]![0])).toEqual({
    event: 'timing',
    journey: 'save',
    steps: { auth: 7, save: 9 },
    total: 18,
    outcome: 200,
  });
});

it.each([
  ['fictional-provider/model-1:variant', 'fictional-provider/model-1:variant'],
  ['Fictional Person', undefined],
  ['fictional@example.example', undefined],
  [`provider/${'x'.repeat(120)}`, undefined],
])('filters a model id before logging', async (model, expected) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  await withTiming(true, 'scan', async (timer) => {
    timer?.model(model);
    return new Response();
  });
  expect(log).toHaveBeenCalledOnce();
  expect(JSON.parse(log.mock.calls[0]![0]).model).toBe(expected);
});
