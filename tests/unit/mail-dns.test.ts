import { describe, expect, it, vi } from 'vitest';
import { emailDomain, suggestedDomain } from '@/lib/autopilot/address';
import {
  checkSender,
  createMailRouteCheck,
  DAY_MS,
  senderWarning,
  type MailDns,
} from '@/lib/mailbox/dns-checks';
import { createSenderCheckHandler } from '@/lib/mailbox/sender-check';
import type { JobContext } from '@/lib/jobs/types';

const failed = (code: string) => Promise.reject(Object.assign(new Error('DNS'), { code }));
const absent = () => failed('ENODATA');
const dns = (overrides: Partial<MailDns> = {}): MailDns => ({
  mx: vi.fn(absent),
  a: vi.fn(absent),
  aaaa: vi.fn(absent),
  txt: vi.fn(absent),
  ...overrides,
});

describe('recipient DNS', () => {
  it.each(['a..b@example.com', 'a@-example.com', 'a@x', 'a@b.com?x=1', 'a@b@example.com'])(
    'rejects broken syntax for %s',
    (email) => expect(emailDomain(email)).toBeNull(),
  );

  it.each([
    ['tom@gmial.com', 'gmail.com'],
    ['tom@OUTLOK.COM', 'outlook.com'],
    ['tom@business.con', 'business.com'],
    ['tom+tag@business.co.uk', null],
  ])('uses conservative typo suggestions for %s', (email, expected) =>
    expect(suggestedDomain(email)).toBe(expected),
  );

  it('caches MX results by domain for up to one day', async () => {
    let now = 0;
    const mx = vi.fn().mockResolvedValue([{ priority: 10, exchange: 'mx.example' }]);
    const a = vi.fn(absent);
    const check = createMailRouteCheck(dns({ mx, a }), () => now);
    expect(await Promise.all([check('example.com'), check('example.com')])).toEqual([
      'accepts',
      'accepts',
    ]);
    expect(await check('other.example')).toBe('accepts');
    now = DAY_MS - 1;
    expect(await check('example.com')).toBe('accepts');
    expect(mx).toHaveBeenCalledTimes(2);
    now++;
    expect(await check('example.com')).toBe('accepts');
    expect(mx).toHaveBeenCalledTimes(3);
    expect(a).not.toHaveBeenCalled();
  });

  it.each(['', '.'])('recognizes null MX (%j) without falling back to an IP', async (exchange) => {
    const a = vi.fn().mockResolvedValue(['192.0.2.1']);
    const check = createMailRouteCheck(dns({ mx: async () => [{ priority: 0, exchange }], a }));
    expect(await check('example.com')).toBe('no_mail');
    expect(a).not.toHaveBeenCalled();
  });

  it.each(['a', 'aaaa'] as const)('accepts a fallback %s record', async (type) => {
    expect(await createMailRouteCheck(dns({ [type]: async () => ['exists'] }))('example.com')).toBe(
      'accepts',
    );
  });

  it('distinguishes no route from timeouts and server failures and retries an unknown result', async () => {
    expect(await createMailRouteCheck(dns())('example.com')).toBe('no_mail');
    const mx = vi.fn().mockRejectedValueOnce({ code: 'ETIMEOUT' }).mockResolvedValue([]);
    const a = vi.fn(() => failed('ESERVFAIL'));
    const aaaa = vi.fn().mockRejectedValueOnce({ code: 'ENOTFOUND' }).mockResolvedValue(['exists']);
    const check = createMailRouteCheck(dns({ mx, a, aaaa }));
    expect(await check('example.com')).toBe('unknown');
    expect(await check('example.com')).toBe('unknown');
    expect(await check('example.com')).toBe('accepts');
  });
});

describe('sender DNS', () => {
  it('skips consumer mailboxes and checks the known Google and Microsoft selectors', async () => {
    const txt = vi.fn(async (name: string) => {
      if (name === 'company.example') return [['v=sp', 'f1 -all']];
      if (name.startsWith('_dmarc')) return [['v=DMARC1; p=none']];
      if (name.startsWith('selector2')) return [['v=DKIM1; p=publickey']];
      return absent();
    });
    const records = dns({ txt });
    expect(await checkSender(records, 'rep@gmail.com', 'google')).toBeNull();
    expect(await checkSender(records, 'rep@outlook.com', 'microsoft')).toBeNull();
    expect(txt).not.toHaveBeenCalled();
    expect(await checkSender(records, 'rep@company.example', 'google')).toEqual({
      spf: true,
      dmarc: true,
      dkim: 'could_not_confirm',
    });
    expect(await checkSender(records, 'rep@company.example', 'microsoft')).toEqual({
      spf: true,
      dmarc: true,
      dkim: 'confirmed',
    });
    expect(txt.mock.calls.flat()).toContain('google._domainkey.company.example');
    expect(txt.mock.calls.flat()).toContain('selector1._domainkey.company.example');
  });

  it('warns only about missing SPF and DMARC, including when one answer is temporary', async () => {
    const result = await checkSender(
      dns({ txt: (name) => (name.startsWith('_dmarc') ? failed('ETIMEOUT') : absent()) }),
      'rep@company.example',
      'google',
    );
    expect(result).toEqual({ spf: false, dmarc: null, dkim: 'could_not_confirm' });
    expect(senderWarning(result)).toMatch(/add: SPF$/);
    expect(senderWarning({ spf: false, dmarc: false })).toMatch(/add: SPF and DMARC$/);
    expect(senderWarning({ spf: true, dmarc: null })).toBeNull();
  });

  it('stores the check for this connection and waits at least one day between lookups', async () => {
    let now = Date.parse('2026-12-24T12:00:00Z');
    let checkedAt: string | null = null;
    const userId = crypto.randomUUID();
    const connectionId = crypto.randomUUID();
    const txt = vi.fn(absent);
    const save = vi.fn(async (_user: string, _connection: string, at: string) => {
      checkedAt = at;
    });
    const read = vi.fn(async () => ({
      address: 'rep@company.example',
      provider: 'google' as const,
      checkedAt,
    }));
    const defer = vi.fn((): never => {
      throw new Error('deferred');
    });
    const handler = createSenderCheckHandler({ dns: dns({ txt }), now: () => now, read, save });
    const context = {
      job: { user_id: userId, payload: { connection_id: connectionId } },
      defer,
    } as unknown as JobContext;
    await expect(handler(context)).rejects.toThrow('deferred');
    expect(read).toHaveBeenCalledWith(userId, connectionId);
    expect(save).toHaveBeenCalledWith(userId, connectionId, checkedAt, {
      spf: false,
      dmarc: false,
      dkim: 'could_not_confirm',
    });
    expect(defer).toHaveBeenLastCalledWith(86_400);
    now += DAY_MS - 1000;
    await expect(handler(context)).rejects.toThrow('deferred');
    expect(defer).toHaveBeenLastCalledWith(1);
    expect(txt).toHaveBeenCalledTimes(3);
    now += 1000;
    await expect(handler(context)).rejects.toThrow('deferred');
    expect(txt).toHaveBeenCalledTimes(6);
  });
});
