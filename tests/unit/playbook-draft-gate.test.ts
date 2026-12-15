import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ chatMock: vi.fn(), pitchMock: vi.fn() }));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/server', () => ({ getRep: async () => ({ userId: 'u1', email: 'a@b.co' }) }));
// The draft runs on the chat model, so only the chat model may open the gate.
vi.mock('@/lib/ai/models', () => ({
  chatUsesMock: mocks.chatMock,
  pitchUsesMock: mocks.pitchMock,
  modelFor: () => ({ id: 'x', model: {} }),
}));
vi.mock('@/lib/security/rate-limit', () => ({ checkRateLimit: async () => ({ allowed: false }) }));
vi.mock('@/lib/security/budget', () => ({ spendDailyBudget: async () => null }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({}) }));
vi.mock('@/lib/alert', () => ({ alert: vi.fn() }));

import { POST } from '@/app/api/playbook/draft/route';

const call = () =>
  POST(
    new Request('http://localhost/api/playbook/draft', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ problem: 'slow quotes' }),
    }),
  );

beforeEach(() => vi.resetAllMocks());

describe('POST /api/playbook/draft gate', () => {
  it('refuses when the chat model is the mock, whatever MODEL_PITCH is', async () => {
    mocks.chatMock.mockReturnValue(true);
    mocks.pitchMock.mockReturnValue(false);
    expect((await call()).status).toBe(501);
  });
  it('goes on when the chat model is real, whatever MODEL_PITCH is', async () => {
    mocks.chatMock.mockReturnValue(false);
    mocks.pitchMock.mockReturnValue(true);
    expect((await call()).status).toBe(429); // got past the gate, stopped by the stubbed rate limit
  });
});
