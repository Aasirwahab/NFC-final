import { describe, expect, it } from 'vitest';
import { contactAlertEmail } from '@/lib/email/contact-alert';
import type { OutgoingEmail } from '@/lib/email/mailer';
import { createNotifyContactHandler, type ContactAlertData } from '@/lib/notify/contact';
import type { Job, JobContext } from '@/lib/jobs/types';

/**
 * The contact alert: "Tom shared their details".
 */

const SESSION = '11111111-1111-4111-8111-111111111111';

const NOW = Date.parse('2026-11-14T12:30:00.000Z');

const tom: ContactAlertData = {
  status: 'active',
  to: 'zaid@tma.example',
  repFirstName: 'Zaid',
  prospectName: 'Tom Hargreaves',
  email: 'tom@example.com',
  phone: null,
  answers: [{ label: 'Name', value: 'Tom Hargreaves' }],
  consentAt: '2026-11-14T12:00:00.000Z',
};

type Kind = 'contact' | 'request';
type Loaded = ContactAlertData | null;
function harness(
  data: Loaded | ((kind: Kind) => Loaded),
  // A bare time is the last contact-form alert; an object sets each kind.
  lastAlert: string | Partial<Record<Kind, string>> | null = null,
  nowMs = NOW,
) {
  const sent: OutgoingEmail[] = [];
  const logs: { event: string; details: Record<string, unknown> }[] = [];
  const recorded: string[] = [];
  const recordedRequests: (string | undefined)[] = [];
  const kinds: Kind[] = [];
  const alerted = new Set<string>();
  const checkpoints = new Map<string, unknown>();

  const handler = createNotifyContactHandler({
    load: async (_id, kind) => (typeof data === 'function' ? data(kind) : data),
    send: async (email) => {
      sent.push(email);
      return 'sent';
    },
    appUrl: 'https://taplead.app',
    lastAlertAt: async (_id, kind) =>
      (typeof lastAlert === 'object' && lastAlert
        ? lastAlert[kind]
        : kind === 'contact'
          ? lastAlert
          : null) ?? null,
    alreadyAlerted: async (_id, kind, consentAt) => alerted.has(`${kind}:${consentAt}`),
    recordAlert: async (id, kind, consentAt, requestId) => {
      recordedRequests.push(requestId);
      recorded.push(id);
      kinds.push(kind);
      alerted.add(`${kind}:${consentAt}`);
    },
    now: () => nowMs,
    log: (event, details) => logs.push({ event, details }),
  });

  // A minimal JobContext with real checkpoint semantics: a saved step is not re-run.
  const context = (jobSessionId: string | null = SESSION): JobContext =>
    ({
      job: { id: 'job-1', session_id: jobSessionId } as Job,
      step: async (name: string, _estimate: number, fn: () => Promise<never>) => {
        if (checkpoints.has(name)) return checkpoints.get(name);
        const output = await fn();
        checkpoints.set(name, output);
        return output;
      },
      defer: () => {
        throw new Error('not used');
      },
    }) as unknown as JobContext;

  return { handler, context, sent, logs, recorded, recordedRequests, kinds, alerted };
}

describe('the notify_contact handler', () => {
  it('emails the rep once, with an idempotency key tied to the session', async () => {
    const { handler, context, sent } = harness(tom);
    await handler(context());

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('zaid@tma.example');
    expect(sent[0]!.subject).toBe('Tom shared their details');
    expect(sent[0]!.idempotencyKey).toBe(`notify_contact:${SESSION}:contact:${tom.consentAt}`);
    expect(sent[0]!.text).toContain(`https://taplead.app/sessions/${SESSION}/edit`);
  });

  it('does not send again when a retry resumes after the send was checkpointed', async () => {
    const { handler, context, sent } = harness(tom);
    const ctx = context();
    await handler(ctx);
    await handler(ctx);
    expect(sent).toHaveLength(1);
  });

  it('sends nothing for a session voided since details were shared', async () => {
    const { handler, context, sent, logs } = harness({ ...tom, status: 'voided' });
    await handler(context());
    expect(sent).toEqual([]);
    expect(logs[0]).toMatchObject({
      event: 'contact_alert_skipped',
      details: { reason: 'voided' },
    });
  });

  it('sends nothing, and does not fail, when the rep has no email address', async () => {
    const { handler, context, sent } = harness({ ...tom, to: null });
    await handler(context());
    expect(sent).toEqual([]);
  });

  it('uses the latest contact and consent timestamp when the job runs', async () => {
    const data = { ...tom };
    const { handler, context, sent } = harness(data);
    data.email = 'latest@example.com';
    data.consentAt = '2026-11-14T13:00:00.000Z';
    await handler(context());
    expect(sent[0]!.text).toContain('latest@example.com');
    expect(sent[0]!.idempotencyKey).toBe(`notify_contact:${SESSION}:contact:${data.consentAt}`);
  });
  it.each([null, { ...tom, consentAt: null }, { ...tom, email: null, phone: null }])(
    'skips a missing or unconsented contact',
    async (data) => {
      const { handler, context, sent } = harness(data);
      await handler(context());
      expect(sent).toEqual([]);
    },
  );
  describe('request alerts', () => {
    const recent = new Date(NOW - 2 * 60_000).toISOString();
    const asked: ContactAlertData = {
      ...tom,
      consentAt: '2026-11-14T12:28:00.000Z',
      request: { kind: 'call', channel: 'call' },
    };
    const both = (kind: Kind) => (kind === 'request' ? asked : tom);

    it('sends a request right after a contact-form alert', async () => {
      const { handler, context, sent, kinds } = harness(asked, { contact: recent });
      await handler(context());
      expect(sent).toHaveLength(1);
      expect(kinds).toEqual(['request']);
    });
    it('keys the email and the record by request id, so a re-queue never sends twice', async () => {
      const withId = { ...asked, requestId: 'req-1' };
      const { handler, context, sent, recordedRequests } = harness(withId);
      await handler(context());
      expect(sent).toHaveLength(1);
      expect(sent[0]!.idempotencyKey).toBe(`notify_contact:${SESSION}:request:req-1`);
      expect(recordedRequests).toEqual(['req-1']);
    });
    it('does not repeat an alert already sent for the same request (job retry)', async () => {
      const { handler, context, sent, alerted } = harness(asked);
      alerted.add(`request:${asked.consentAt}`);
      await handler(context());
      expect(sent).toEqual([]);
    });
    it('sends an edited request within 10 minutes of the previous one', async () => {
      const edited = { ...asked, consentAt: '2026-11-14T12:29:00.000Z' };
      const { handler, context, sent, alerted } = harness(edited, { request: recent });
      alerted.add(`request:${asked.consentAt}`);
      await handler(context());
      expect(sent).toHaveLength(1);
      expect(sent[0]!.idempotencyKey).toBe(`notify_contact:${SESSION}:request:${edited.consentAt}`);
    });
    it('keeps the contact-form cooldown separate after a request', async () => {
      const first = harness(tom, { request: recent });
      await first.handler(first.context());
      expect(first.sent).toHaveLength(1);
      expect(first.kinds).toEqual(['contact']);
      const second = harness(tom, { contact: recent });
      await second.handler(second.context());
      expect(second.sent).toEqual([]);
    });
    it('sends both when a request and a contact form are waiting, in either order', async () => {
      // Request first then form, and form first then request, look the same to the
      // job: both are open when it runs, so both must go out.
      const { handler, context, sent, kinds } = harness(both);
      await handler(context());
      expect(sent).toHaveLength(2);
      expect(kinds.sort()).toEqual(['contact', 'request']);
    });
    it('sends a request that arrives while the job is already sending', async () => {
      // The job loaded request A; request B replaces it during the send. The enqueue
      // for B was swallowed by the one-live-job rule, so this job must pick B up.
      let current: ContactAlertData | null = asked;
      const { handler, context, sent } = harness((kind) => (kind === 'request' ? current : null));
      const first = context();
      const original = first.step.bind(first);
      let swapped = false;
      first.step = (async (name: string, est: number, fn: () => Promise<never>) => {
        const out = await original(name, est, fn);
        if (!swapped && name.startsWith('record:request')) {
          swapped = true;
          current = { ...asked, consentAt: '2026-11-14T12:29:00.000Z' };
        }
        return out;
      }) as typeof first.step;
      await handler(first);
      expect(sent).toHaveLength(2);
      expect(sent[1]!.idempotencyKey).toContain('2026-11-14T12:29:00.000Z');
    });
    it('does not resend on a retry after both alerts were checkpointed', async () => {
      const { handler, context, sent } = harness(both);
      const ctx = context();
      await handler(ctx);
      await handler(ctx);
      expect(sent).toHaveLength(2);
    });
  });
  it('records a sent alert and skips a second one within 10 minutes, logging it', async () => {
    const first = harness(tom);
    await first.handler(first.context());
    expect(first.recorded).toEqual([SESSION]);

    const recent = new Date(NOW - 9 * 60_000).toISOString();
    const second = harness(tom, recent);
    await second.handler(second.context());
    expect(second.sent).toEqual([]);
    expect(second.recorded).toEqual([]);
    expect(second.logs[0]).toMatchObject({
      event: 'contact_alert_skipped',
      details: { reason: 'recent_alert' },
    });
  });
  it('sends again once the last alert is more than 10 minutes old', async () => {
    const old = new Date(NOW - 11 * 60_000).toISOString();
    const { handler, context, sent, recorded } = harness(tom, old);
    await handler(context());
    expect(sent).toHaveLength(1);
    expect(recorded).toEqual([SESSION]);
  });
  it('fails permanently for a job with no session', async () => {
    const { handler, context } = harness(tom);
    await expect(handler(context(null))).rejects.toThrow(/no session/);
  });
});

describe('contactAlertEmail', () => {
  const input = {
    repFirstName: 'Zaid',
    prospectName: 'Tom Hargreaves',
    email: 'tom@example.com',
    phone: '+447700900123',
    answers: [
      { label: 'Name', value: 'Tom Hargreaves' },
      { label: 'Best time?', value: 'Morning' },
    ],
    sessionUrl: 'https://taplead.app/sessions/x/edit',
  };
  it('includes full shared contact, snapshot answers and a session link', () => {
    const email = contactAlertEmail(input);
    expect(email.subject).toBe('Tom shared their details');
    for (const value of [
      'tom@example.com',
      '+447700900123',
      'Name: Tom Hargreaves',
      'Best time? Morning',
      input.sessionUrl,
    ]) {
      expect(email.text).toContain(value);
      expect(email.html).toContain(value);
    }
  });
  it('escapes every HTML value including labels and contact', () => {
    const email = contactAlertEmail({
      ...input,
      repFirstName: '<rep>',
      prospectName: '<img src=x>',
      email: '<email>',
      phone: '<phone>',
      answers: [{ label: '<label>', value: '<script>"&' }],
      sessionUrl: 'https://example.com/"',
    });
    for (const value of ['<rep>', '<img', '<email>', '<phone>', '<label>', '<script>'])
      expect(email.html).not.toContain(value);
    expect(email.html).toContain('&lt;script&gt;&quot;&amp;');
    expect(email.html).toContain('href="https://example.com/&quot;"');
  });
  it('uses Someone without a name', () => {
    expect(contactAlertEmail({ ...input, prospectName: ' ' }).subject).toBe(
      'Someone shared their details',
    );
  });
});

it('alerts once for a failed copy even after a recent contact alert', async () => {
  const h = harness({ ...tom, copyFailed: true }, new Date(NOW - 1000).toISOString());
  await h.handler(h.context());
  await h.handler(h.context());
  expect(h.sent).toHaveLength(1);
  expect(h.sent[0]?.text).toContain('Copy not sent.');
});
