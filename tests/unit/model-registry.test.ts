import { generateText } from 'ai';
import { afterEach, expect, it, vi } from 'vitest';

const { env } = vi.hoisted(() => ({
  env: { MODEL_PROVIDER: 'openrouter', MODEL_API_KEY: 'test', MODEL_CHAT: 'test/chat' } as Record<
    string,
    string
  >,
}));
vi.mock('@/lib/env', () => ({ env }));
vi.mock('@/lib/ai/provider-alert', () => ({ reportAiProviderFailure: vi.fn() }));

import { reportAiProviderFailure } from '@/lib/ai/provider-alert';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('keeps chat defaults and sends configured reasoning with private routing', async () => {
  Object.assign(env, { MODEL_NOTE: 'test/note', MODEL_NOTE_THINKING: 'off' });
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(init.body as string));
    return Response.json({
      id: 'test',
      choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
    });
  });
  const { modelFor } = await import('@/lib/ai/models');
  const note = modelFor('note');
  const plan = modelFor('plan');
  expect(note.id).toBe('test/note');
  expect(plan.id).toBe('test/chat');
  expect(modelFor('rewrite').id).toBe('test/chat');
  await generateText({ model: note.model, prompt: 'Test', maxRetries: 0 });
  await generateText({ model: plan.model, prompt: 'Test', maxRetries: 0 });
  const provider = { zdr: true, data_collection: 'deny' };
  expect(requests[0]).toMatchObject({
    model: 'test/note',
    provider,
    reasoning: { effort: 'none' },
  });
  expect(requests[1]).toMatchObject({ model: 'test/chat', provider });
  expect(requests[1]).not.toHaveProperty('reasoning');
});

it('sends minimal scan reasoning through private routing and reports fallback failures', async () => {
  vi.resetModules();
  Object.assign(env, {
    MODEL_VISION: 'test/primary',
    MODEL_SCAN_THINKING: 'minimal',
    MODEL_SCAN_FALLBACK: 'test/fallback',
    MODEL_SCAN_FALLBACK_THINKING: 'off',
  });
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(init.body as string));
    if (requests.length === 2)
      return Response.json({ error: { message: 'down' } }, { status: 503 });
    return Response.json({
      id: 'test',
      choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
    });
  });
  const { visionModel } = await import('@/lib/ai/models');
  const primary = visionModel();
  const fallback = visionModel('fallback');
  await generateText({ model: primary!.model, prompt: 'Test', maxRetries: 0 });
  await expect(
    generateText({ model: fallback!.model, prompt: 'Test', maxRetries: 0 }),
  ).rejects.toThrow();
  const provider = { zdr: true, data_collection: 'deny' };
  expect(requests).toMatchObject([
    { model: 'test/primary', provider, reasoning: { effort: 'minimal' } },
    { model: 'test/fallback', provider, reasoning: { effort: 'none' } },
  ]);
  expect(reportAiProviderFailure).toHaveBeenCalledWith(
    expect.objectContaining({ statusCode: 503 }),
    'test/fallback:thinking=off',
  );
});

it.each([
  ['test/primary', 'minimal', 'test/primary', 'minimal', false],
  ['test/primary', 'minimal', 'test/primary', 'off', true],
  ['mock', 'default', 'test/fallback', 'default', false],
])(
  'resolves a usable fallback for %s (%s) and %s (%s): %s',
  async (primary, thinking, fallback, fallbackThinking, usable) => {
    vi.resetModules();
    Object.assign(env, {
      MODEL_VISION: primary,
      MODEL_SCAN_THINKING: thinking,
      MODEL_SCAN_FALLBACK: fallback,
      MODEL_SCAN_FALLBACK_THINKING: fallbackThinking,
    });
    const { visionModel } = await import('@/lib/ai/models');
    expect(visionModel('fallback') !== null).toBe(usable);
  },
);

it('raises no provider alert when the cancelled loser returns an error', async () => {
  vi.resetModules();
  Object.assign(env, { MODEL_VISION: 'test/primary', MODEL_SCAN_THINKING: 'default' });
  const started = Promise.withResolvers<void>();
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    started.resolve();
    await new Promise<void>((resolve) =>
      init.signal?.addEventListener('abort', () => resolve(), { once: true }),
    );
    return Response.json({ error: { message: 'down' } }, { status: 503 });
  });
  const { visionModel } = await import('@/lib/ai/models');
  const loser = new AbortController();
  const failure = expect(
    generateText({
      model: visionModel()!.model,
      prompt: 'Test',
      maxRetries: 0,
      abortSignal: loser.signal,
    }),
  ).rejects.toThrow();
  await started.promise;
  loser.abort();
  await failure;
  expect(reportAiProviderFailure).not.toHaveBeenCalled();
});
