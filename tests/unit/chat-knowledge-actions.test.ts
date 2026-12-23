import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dismissUnansweredAction, saveKnowledgeAction } from '@/app/(app)/settings/actions';

const mocks = vi.hoisted(() => ({
  requireRep: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock('@/lib/db/server', () => ({ requireRep: mocks.requireRep }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({ rpc: mocks.rpc, from: mocks.from }),
}));
vi.mock('@/lib/env', () => ({ env: { PITCH_V14_ENABLED: false } }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

function answer(fields: Record<string, string> = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    topic: 'faq',
    content: '  Two weeks.  ',
    unanswered_id: '42',
    public_question: 'How long does it take?',
    ...fields,
  }))
    form.set(key, value);
  return form;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireRep.mockResolvedValue({ userId: 'rep-id' });
  mocks.rpc.mockResolvedValue({ error: null });
});

describe('answering from the knowledge save action', () => {
  it('uses the authenticated owner and a trimmed answer in the atomic save', async () => {
    expect(
      await saveKnowledgeAction(
        {},
        answer({ user_id: 'forged-owner', question: 'forged question' }),
      ),
    ).toEqual({ saved: true });
    expect(mocks.rpc).toHaveBeenCalledWith('answer_chat_question', {
      p_id: 42,
      p_user_id: 'rep-id',
      p_public_question: 'How long does it take?',
      p_answer: 'Two weeks.',
      p_topic: 'faq',
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/settings');
  });

  const invalidAnswers: Record<string, string>[] = [
    { content: '  ' },
    { public_question: '  ' },
    { content: 'x'.repeat(20_001) },
    { unanswered_id: '-1' },
    { unanswered_id: '1.5' },
    { unanswered_id: '9007199254740992' },
  ];
  it.each(invalidAnswers)('rejects invalid answers or IDs', async (fields) => {
    expect(await saveKnowledgeAction({}, answer(fields))).toHaveProperty('error');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('reports a full knowledge topic without claiming success', async () => {
    mocks.rpc.mockResolvedValue({ error: { message: 'knowledge_too_long' } });
    expect(await saveKnowledgeAction({}, answer())).toEqual({
      error: 'That topic is full. Shorten it in your knowledge base, then try again.',
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('does not call the service client when authentication fails', async () => {
    mocks.requireRep.mockRejectedValue(new Error('unauthenticated'));
    await expect(saveKnowledgeAction({}, answer())).rejects.toThrow('unauthenticated');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe('dismissing an unanswered question', () => {
  it('goes through the session-locking function for the authenticated rep', async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await dismissUnansweredAction({}, answer())).toEqual({ saved: true });
    expect(mocks.rpc).toHaveBeenCalledWith('dismiss_chat_question', {
      p_id: 42,
      p_user_id: 'rep-id',
    });
  });

  it.each([
    { data: false, error: null },
    { data: null, error: { message: 'failed' } },
  ])('reports a hidden or missing question, or a failed call', async (result) => {
    mocks.rpc.mockResolvedValue(result);
    expect(await dismissUnansweredAction({}, answer())).toHaveProperty('error');
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
