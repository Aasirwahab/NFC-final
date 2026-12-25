import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { trackBookingOpen, trackPageReturn } from '@/lib/landing/interaction';
import { createNotifyBookingHandler } from '@/lib/notify/booking';
import type { Job, JobContext } from '@/lib/jobs/types';
import type { Mailer } from '@/lib/email/mailer';

const { apiSend } = vi.hoisted(() => ({ apiSend: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/http/client', () => ({ apiSend }));
beforeEach(() => apiSend.mockClear());
afterEach(() => vi.useRealTimers());

it('ignores a synthetic booking click when enabled and preserves the old count when off', () => {
  trackBookingOpen('ABCDEFGH', true, false);
  expect(apiSend).not.toHaveBeenCalled();
  trackBookingOpen('ABCDEFGH', false, false);
  expect(apiSend).toHaveBeenLastCalledWith(
    '/api/landing/ABCDEFGH/booking-opened',
    'POST',
    undefined,
    undefined,
  );
  trackBookingOpen('ABCDEFGH', true, true);
  expect(apiSend).toHaveBeenLastCalledWith(
    '/api/landing/ABCDEFGH/booking-opened',
    'POST',
    undefined,
    {
      headers: { 'x-page-interaction': '1' },
    },
  );
});

const input = (type: string, trusted = true) =>
  Object.defineProperty(new Event(type), 'isTrusted', { value: trusted });

it('requires visible, trusted input and sends once for a fresh navigation to a viewed page', () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  const stop = trackPageReturn('ABCDEFGH', page as unknown as Document, true);
  page.dispatchEvent(input('keydown'));
  page.visibilityState = 'visible';
  page.dispatchEvent(input('pointerdown', false));
  page.dispatchEvent(input('scroll')); // also generated for programmatic scrolls
  expect(apiSend).not.toHaveBeenCalled();
  page.dispatchEvent(input('wheel'));
  page.dispatchEvent(input('touchstart'));
  stop();
  expect(apiSend).toHaveBeenCalledExactlyOnceWith(
    '/api/landing/ABCDEFGH/page-returned',
    'POST',
    undefined,
    {
      headers: { 'x-page-interaction': '1' },
    },
  );
});

it('counts an idle first-visit tab and counts it again after restoration and visible input', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const stop = trackPageReturn('ABCDEFGH', page as unknown as Document, false);
  const minute = 60_000;
  const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

  page.dispatchEvent(input('pointerdown'));
  advance(20 * minute);
  page.dispatchEvent(input('wheel'));
  advance(30 * minute - 1);
  page.dispatchEvent(input('keydown'));
  expect(apiSend).not.toHaveBeenCalled();
  advance(30 * minute);
  page.dispatchEvent(input('touchstart'));
  expect(apiSend).toHaveBeenCalledTimes(1);

  page.visibilityState = 'hidden';
  advance(3 * 60 * minute);
  page.dispatchEvent(input('keydown'));
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  expect(apiSend).toHaveBeenCalledTimes(1);
  page.dispatchEvent(input('click'));
  expect(apiSend).toHaveBeenCalledTimes(2);

  stop();
  advance(30 * minute);
  page.dispatchEvent(input('keydown'));
  expect(apiSend).toHaveBeenCalledTimes(2);
});

const sessionId = '11111111-1111-4111-8111-111111111111';
const context = {
  job: { session_id: sessionId, payload: { opened_at: '2026-12-25T20:14:00Z' } } as Partial<Job>,
  step: async (_name, _estimate, work) => work(),
} as JobContext;

it('emails the rep with neutral wording, a calendar check, topics and one app link', async () => {
  const send = vi.fn<Mailer>().mockResolvedValue('sent');
  const lead = {
    name: 'Sarah Chen',
    timezone: 'UTC',
    topics: ['pricing', 'setup'],
    to: 'rep@example.test',
  };
  const load = vi.fn(async () => lead);
  const claim = vi.fn(async () => true);
  const handler = createNotifyBookingHandler({ load, claim, send, appUrl: 'https://app.example' });
  await handler(context);
  const [email] = send.mock.calls[0]!;
  expect(email.to).toBe('rep@example.test');
  expect(email.subject).toBe('Sarah Chen: booking opened, not finished');
  expect(email.text).toContain(
    "Sarah's booking page was opened at 20:14. We have not seen a booking yet.",
  );
  expect(email.text).toContain('You talked about: pricing, setup.');
  expect(email.text).toContain('Check your calendar first');
  expect(email.html.match(/<a href=/g)).toHaveLength(1);
  expect(email.html).toContain(`/sessions/${sessionId}/edit?tab=follow`);
  expect(email.html).toContain('Message Sarah');
  expect(email.text).toContain(
    'Someone else may have opened the link. Turn these off in Settings.',
  );

  lead.name = '陈怡';
  lead.timezone = 'Asia/Tokyo';
  await handler(context);
  expect(send.mock.calls[1]?.[0].text).toContain("陈怡's booking page was opened at 05:14");

  claim.mockResolvedValue(false);
  await handler(context);
  expect(send).toHaveBeenCalledTimes(2);
});
