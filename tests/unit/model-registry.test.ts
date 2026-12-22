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

afterEach(() => vi.unstubAllGlobals());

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
