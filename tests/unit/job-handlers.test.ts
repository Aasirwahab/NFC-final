import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ email: false, ran: 0 }));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/env', () => ({ env: { VERCEL_ENV: 'development' } }));
vi.mock('@/lib/ai/models', () => ({ enrichmentDisabled: () => false }));
vi.mock('@/lib/email/mailer', () => ({ emailConfigured: () => state.email }));
vi.mock('@/lib/enrich/deps', () => ({ productionEnrichDeps: () => ({}) }));
vi.mock('@/lib/enrich/pipeline', () => ({ createEnrichHandler: () => async () => undefined }));
vi.mock('@/lib/followup/deps', () => ({ productionFollowupDeps: () => ({}) }));
vi.mock('@/lib/followup/handler', () => ({ createFollowupHandler: () => async () => undefined }));
vi.mock('@/lib/notify/card-lead', () => ({
  createNotifyCardLeadHandler: () => async () => void (state.ran += 1),
}));
vi.mock('@/lib/notify/card-lead-deps', () => ({ productionNotifyCardLeadDeps: () => ({}) }));
vi.mock('@/lib/notify/contact', () => ({
  createNotifyContactHandler: () => async () => void (state.ran += 1),
}));
vi.mock('@/lib/notify/contact-deps', () => ({ productionNotifyContactDeps: () => ({}) }));
vi.mock('@/lib/notify/digest', () => ({ createEventDigestHandler: () => async () => undefined }));
vi.mock('@/lib/notify/digest-deps', () => ({ productionEventDigestDeps: () => ({}) }));
vi.mock('@/lib/notify/deps', () => ({ productionNotifyTapDeps: () => ({}) }));
vi.mock('@/lib/notify/tap', () => ({ createNotifyTapHandler: () => async () => undefined }));

import { handlers } from '@/lib/jobs/handlers';

const context = { job: { id: 'job-1', session_id: 's-1' } } as never;

describe.each(['notify_contact', 'notify_card_lead'])('%s without a mail provider', (type) => {
  beforeEach(() => {
    state.ran = 0;
    vi.restoreAllMocks();
  });

  it('logs email_skipped instead of dropping the alert silently', async () => {
    state.email = false;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await handlers[type]!(context);
    expect(state.ran).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"event":"email_skipped"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"job":"${type}"`));
  });

  it('runs the handler when email is configured', async () => {
    state.email = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await handlers[type]!(context);
    expect(state.ran).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });
});
