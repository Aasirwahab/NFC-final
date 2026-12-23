import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/capture/speech/route';
import { POST as note } from '@/app/api/capture/note/route';
import { SpeechUnavailableError, transcribeSpeech } from '@/lib/capture/speech';
import { FixedApiError, callFixedApi } from '@/lib/http/fixed-api';
import { resetAiProviderAlerts } from '@/lib/ai/provider-alert';
import { EMPTY_FILL } from '@/lib/capture/note';

const mocks = vi.hoisted(() => ({
  env: {
    MODEL_PROVIDER: 'openrouter',
    MODEL_API_KEY: 'synthetic-key',
    MODEL_SPEECH: 'test/primary' as string | undefined,
    MODEL_SPEECH_FALLBACK: 'test/fallback',
    TIMINGS_ENABLED: false,
  },
  rep: vi.fn(),
  approval: vi.fn(),
  rate: vi.fn(),
  daily: vi.fn(),
  alert: vi.fn(),
  extract: vi.fn(),
}));
vi.mock('@/lib/env', () => ({ env: mocks.env }));
vi.mock('@/lib/db/server', () => ({ getRep: mocks.rep }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: mocks.approval }));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: mocks.rate,
  checkDailyBudget: mocks.daily,
}));
vi.mock('@/lib/alert', () => ({ alert: mocks.alert }));
vi.mock('@/lib/http/fixed-api', { spy: true });
vi.mock('@/lib/ai/models', () => ({ modelFor: () => ({ id: 'test/note', model: 'fake' }) }));
vi.mock('@/lib/capture/note', async (original) => ({
  ...(await original<typeof import('@/lib/capture/note')>()),
  extractNote: mocks.extract,
}));

const samples = {
  'audio/mp4': [0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x61],
  'audio/webm': [0x1a, 0x45, 0xdf, 0xa3, 0x80],
  'audio/ogg': [0x4f, 0x67, 0x67, 0x53, 0x00],
} as const;
const upload = vi.mocked(callFixedApi);
const transcript = 'Synthetic transcript from Example Person';
const term = 'Fictional keyterm';

function multipart(
  type = 'audio/mp4',
  bytes = new Uint8Array(samples['audio/mp4']),
  mode = 'recap',
  keyterms: unknown = [` ${term} `],
) {
  const body = new FormData();
  body.set('audio', new File([bytes], 'fictional-audio', { type }));
  body.set('mode', mode);
  body.set('keyterms', JSON.stringify(keyterms));
  return body;
}

function speech(body = multipart(), headers?: HeadersInit) {
  return POST(
    new Request('https://test.example/api/capture/speech', { method: 'POST', body, headers }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  resetAiProviderAlerts();
  mocks.env.MODEL_SPEECH = 'test/primary';
  mocks.env.TIMINGS_ENABLED = false;
  mocks.rep.mockResolvedValue({ userId: 'fictional-rep' });
  mocks.approval.mockResolvedValue(true);
  mocks.rate.mockResolvedValue({ allowed: true });
  mocks.daily.mockResolvedValue({ allowed: true, degraded: false });
  mocks.extract.mockResolvedValue(EMPTY_FILL);
  upload.mockResolvedValue({ text: transcript });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('speech route', () => {
  it.each([
    ['audio/mp4', 'm4a'],
    ['audio/webm', 'webm'],
    ['audio/ogg', 'ogg'],
  ] as const)(
    'accepts %s, maps it to %s and requires private provider routing',
    async (type, format) => {
      const bytes = new Uint8Array(samples[type]);
      const response = await speech(multipart(type, bytes));
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ text: transcript, speakers: false });
      expect(upload).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          url: 'https://openrouter.ai/api/v1/audio/transcriptions',
          body: {
            model: 'test/primary',
            input_audio: { data: Buffer.from(bytes).toString('base64'), format },
            provider: { zdr: true, data_collection: 'deny' },
            keyterms: [term],
            response_format: 'json',
          },
        }),
      );
      expect(mocks.rate).toHaveBeenCalledWith('speech', 'fictional-rep');
      expect(mocks.daily).toHaveBeenCalledExactlyOnceWith('speech', 'fictional-rep', 80);
    },
  );

  it('joins consecutive words and numbers speakers by first appearance', async () => {
    const labels = [2, 2, 0, 2];
    upload.mockResolvedValue({
      text: transcript,
      words: ['Hello', 'there', 'Thanks', 'Welcome'].map((word, index) => ({
        word,
        start: index,
        end: index + 1,
        speaker: labels[index],
      })),
    });
    const response = await speech(multipart('audio/mp4', undefined, 'both', []));
    expect(await response.json()).toEqual({
      text: 'Speaker 1: Hello there\nSpeaker 2: Thanks\nSpeaker 1: Welcome',
      speakers: true,
    });
    expect(upload.mock.calls[0]?.[0].body).toMatchObject({
      response_format: 'verbose_json',
      diarize: true,
      provider: { zdr: true, data_collection: 'deny' },
    });
    expect(upload.mock.calls[0]?.[0].body).not.toHaveProperty('keyterms');
  });

  it('uses string speaker labels and returns plain text when labels are absent', async () => {
    upload
      .mockResolvedValueOnce({
        text: transcript,
        words: [{ word: 'Example', start: 0, end: 1, speaker_label: 'voice-A' }],
      })
      .mockResolvedValueOnce({ text: transcript, words: [{ word: 'Example', start: 0, end: 1 }] });
    expect(await (await speech(multipart(undefined, undefined, 'both'))).json()).toEqual({
      text: 'Speaker 1: Example',
      speakers: true,
    });
    expect(await (await speech(multipart(undefined, undefined, 'both'))).json()).toEqual({
      text: transcript,
      speakers: false,
    });
  });

  it.each([undefined, 'mock'])('returns 501 when the primary is %s', async (id) => {
    mocks.env.MODEL_SPEECH = id;
    expect((await speech()).status).toBe(501);
    expect(mocks.rate).not.toHaveBeenCalled();
    expect(mocks.daily).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('requires an approved rep before rate limiting or spending', async () => {
    mocks.rep.mockResolvedValueOnce(null);
    expect((await speech()).status).toBe(401);
    mocks.approval.mockResolvedValueOnce(false);
    expect((await speech()).status).toBe(403);
    expect(mocks.rate).not.toHaveBeenCalled();
    expect(mocks.daily).not.toHaveBeenCalled();
  });

  it('honors both limits before calling the provider', async () => {
    mocks.rate.mockResolvedValueOnce({ allowed: false });
    expect((await speech()).status).toBe(429);
    expect(mocks.daily).not.toHaveBeenCalled();
    mocks.daily.mockResolvedValue({ allowed: false, degraded: false, retryAfter: 30 });
    expect((await speech()).status).toBe(429);
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ['wrong type', () => multipart('audio/wav')],
    ['wrong magic', () => multipart('audio/ogg')],
    ['empty audio', () => multipart('audio/mp4', new Uint8Array())],
    ['wrong mode', () => multipart(undefined, undefined, 'secret')],
    ['too many keyterms', () => multipart(undefined, undefined, 'recap', Array(41).fill('a'))],
    ['oversized keyterm', () => multipart(undefined, undefined, 'recap', ['a'.repeat(61)])],
    ['blank keyterm', () => multipart(undefined, undefined, 'recap', [' '])],
    ['nonstring keyterm', () => multipart(undefined, undefined, 'recap', [7])],
    [
      'duplicate audio',
      () => {
        const form = multipart();
        form.append('audio', 'fake');
        return form;
      },
    ],
    [
      'invalid keyterms JSON',
      () => {
        const form = multipart();
        form.set('keyterms', '{');
        return form;
      },
    ],
  ] as const)('refuses %s before spending', async (_label, form) => {
    expect((await speech(form())).status).toBe(400);
    expect(mocks.daily).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it('enforces the total streamed cap and cancels the reader even with a false content length', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2_900_000));
        controller.enqueue(new Uint8Array(100_001));
      },
      cancel,
    });
    const request = new Request('https://test.example/api/capture/speech', {
      method: 'POST',
      body,
      duplex: 'half',
      headers: {
        'content-type': 'multipart/form-data; boundary=fictional',
        'content-length': '100',
      },
    } as RequestInit);
    expect((await POST(request)).status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
    expect(
      (
        await speech(multipart(), {
          'content-type': 'multipart/form-data; boundary=fictional',
          'content-length': '3000001',
        })
      ).status,
    ).toBe(413);
    expect(mocks.daily).not.toHaveBeenCalled();
  });
});

describe('speech attempts', () => {
  it.each([
    ['blank text', { text: '   ' }],
    ['wrong text type', { text: 42 }],
    ['malformed words', { text: transcript, words: [{ word: 'bad', speaker: 'no' }] }],
    ['missing text', {}],
  ])('uses one fallback after %s', async (_label, answer) => {
    upload.mockResolvedValueOnce(answer);
    expect((await speech()).status).toBe(200);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[1]?.[0].body).toMatchObject({
      model: 'test/fallback',
      provider: { zdr: true, data_collection: 'deny' },
    });
    expect(mocks.daily).toHaveBeenCalledOnce();
  });

  it('uses the fallback on a model refusing diarization or keyterms', async () => {
    upload.mockRejectedValueOnce(new FixedApiError('status', 'provider text', 400));
    expect((await speech(multipart(undefined, undefined, 'both'))).status).toBe(200);
    expect(upload.mock.calls[1]?.[0].body).toMatchObject({
      keyterms: [term],
      diarize: true,
      response_format: 'verbose_json',
    });
  });

  it('times out the primary, gives the fallback the remaining 15 seconds and aborts both', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    upload.mockImplementation(() => new Promise(() => {}));
    const answer = transcribeSpeech({
      primary: 'test/primary',
      fallback: 'test/fallback',
      type: 'audio/mp4',
      bytes: new Uint8Array(samples['audio/mp4']),
      mode: 'recap',
      keyterms: [],
      signal: new AbortController().signal,
    });
    const rejected = expect(answer).rejects.toBeInstanceOf(SpeechUnavailableError);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(upload).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[0]?.[0].signal?.aborted).toBe(true);
    expect(upload.mock.calls[1]?.[0].timeoutMs).toBe(15_000);
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    expect(upload.mock.calls[1]?.[0].signal?.aborted).toBe(true);
  });

  it('logs only safe timing and provider status metadata even when both attempts fail', async () => {
    mocks.env.TIMINGS_ENABLED = true;
    const logs = ['log', 'warn', 'error'].map((channel) =>
      vi.spyOn(console, channel as 'log' | 'warn' | 'error').mockImplementation(() => {}),
    );
    const data = Buffer.from(samples['audio/mp4']).toString('base64');
    upload.mockRejectedValue(new FixedApiError('status', [term, transcript, data].join(' '), 429));
    const response = await speech();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'speech_unavailable' });
    const output = JSON.stringify([
      ...logs.flatMap((log) => log.mock.calls),
      ...mocks.alert.mock.calls,
    ]);
    for (const secret of [term, transcript, data]) expect(output).not.toContain(secret);
    expect(mocks.alert).toHaveBeenCalledWith('ai_provider_unavailable', {
      provider: 'openrouter',
      model: 'test/primary',
      status: 429,
      reason: 'rate_limited',
    });
    expect(JSON.parse(logs[0]!.mock.calls[0]![0])).toMatchObject({
      journey: 'speech',
      model: 'test/fallback',
      providerCalls: 2,
      steps: { primary: expect.any(Number), fallback: expect.any(Number) },
    });
  });
});

it('accepts a 4000-character note and rejects a longer one before spending', async () => {
  const sendNote = (line: string) =>
    note(
      new Request('https://test.example/api/capture/note', {
        method: 'POST',
        body: JSON.stringify({ line, niches: [] }),
      }),
    );
  expect((await sendNote('a'.repeat(4001))).status).toBe(400);
  expect(mocks.daily).not.toHaveBeenCalled();
  expect((await sendNote('a'.repeat(4000))).status).toBe(200);
  expect(mocks.extract).toHaveBeenCalledWith(expect.objectContaining({ line: 'a'.repeat(4000) }));
});
