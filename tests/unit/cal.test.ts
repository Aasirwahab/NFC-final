import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { readCalWebhook } from '@/lib/booking/cal';
import { parseBookingUrl, isOwnHost } from '@/lib/booking/link';
import { verifyCalSignature } from '@/lib/booking/signature';

/**
 * Booking (§19.1): the link, the signature, and reading the webhook.
 */

const SESSION = '11111111-1111-4111-8111-111111111111';

describe('parseBookingUrl', () => {
  it('splits a Cal.com link into the origin and the path the embed takes', () => {
    expect(parseBookingUrl('https://cal.com/zaid/15min')).toEqual({
      kind: 'cal',
      calOrigin: 'https://cal.com',
      calLink: 'zaid/15min',
    });
    expect(parseBookingUrl('https://app.cal.com/zaid/')).toEqual({
      kind: 'cal',
      calOrigin: 'https://app.cal.com',
      calLink: 'zaid',
    });
  });

  it('keeps only the path of a Cal.com link, so nothing in a query string reaches the embed', () => {
    expect(parseBookingUrl('https://cal.com/zaid?x=<script>#frag')).toEqual({
      kind: 'cal',
      calOrigin: 'https://cal.com',
      calLink: 'zaid',
    });
  });

  it('accepts other providers as plain external links', () => {
    for (const ok of [
      'https://calendly.com/zaid/30min',
      'https://calendar.google.com/calendar/appointments/schedules/AcZss',
      'https://meetings.hubspot.com/zaid?embed=true',
      'https://outlook.office365.com/book/Zaid@tma.example/',
      'https://book.tma.example/zaid/',
      // Look-alikes of Cal.com are just other hosts: they never reach the embed.
      'https://cal.com.evil.example/zaid',
      'https://sub.cal.com/zaid',
    ]) {
      expect(parseBookingUrl(ok), ok).toMatchObject({ kind: 'external' });
    }
    expect(parseBookingUrl(' https://calendly.com/zaid ')).toEqual({
      kind: 'external',
      href: 'https://calendly.com/zaid',
      host: 'calendly.com',
    });
    // A look-alike with non-ASCII letters is shown to the prospect in its ASCII form.
    expect(parseBookingUrl('https://саlendly.com/zaid')).toMatchObject({
      host: expect.stringMatching(/^xn--/),
    });
  });

  it('refuses anything that is not a plain https link to a real host', () => {
    for (const bad of [
      '',
      null,
      undefined,
      'calendly.com/zaid',
      'http://calendly.com/zaid',
      'javascript:alert(1)',
      'data:text/html,<script>1</script>',
      'https://cal.com/',
      'https://user:pass@calendly.com/zaid',
      'https://calendly.com:8443/zaid',
      'https://localhost/zaid',
      'https://intranet/zaid',
      'https://127.0.0.1/zaid',
      'https://[::1]/zaid',
      `https://calendly.com/${'a'.repeat(300)}`,
    ]) {
      expect(parseBookingUrl(bad), String(bad)).toBeNull();
    }
  });

  it('refuses a link to our own app', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.insignar.example');
    try {
      expect(parseBookingUrl('https://app.insignar.example/c/ABCDEFGH')).toBeNull();
      expect(parseBookingUrl('https://www.app.insignar.example/c/x')).toBeNull();
      expect(parseBookingUrl('https://calendly.com/zaid')).not.toBeNull();
      // Every configured host counts, not only the app's own.
      vi.stubEnv('ALLOWED_ORIGINS', 'https://insignar.co.uk, https://go.insignar.example');
      expect(parseBookingUrl('https://insignar.co.uk/book')).toBeNull();
      expect(parseBookingUrl('https://go.insignar.example/book')).toBeNull();
      expect(parseBookingUrl('https://other.insignar.example/book')).not.toBeNull();
      // A trailing DNS dot is the same host (redirect targets can carry one).
      expect(isOwnHost('app.insignar.example.')).toBe(true);
      expect(isOwnHost('WWW.insignar.co.uk.')).toBe(true);
      expect(isOwnHost('calendly.com.')).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('verifyCalSignature', () => {
  const secret = 'whsec_test';
  const body = JSON.stringify({ triggerEvent: 'BOOKING_CREATED' });
  const good = createHmac('sha256', secret).update(body).digest('hex');

  it('accepts the HMAC-SHA256 of the raw body', () => {
    expect(verifyCalSignature(body, good, secret)).toBe(true);
  });

  it('rejects a wrong, missing, malformed or re-serialised signature', () => {
    expect(
      verifyCalSignature(body, good.replace(/.$/, good.endsWith('0') ? '1' : '0'), secret),
    ).toBe(false);
    expect(verifyCalSignature(body, null, secret)).toBe(false);
    expect(verifyCalSignature(body, 'not-hex', secret)).toBe(false);
    expect(verifyCalSignature(body + ' ', good, secret)).toBe(false);
    expect(verifyCalSignature(body, good, 'another-secret')).toBe(false);
  });
});

describe('readCalWebhook', () => {
  const created = {
    triggerEvent: 'BOOKING_CREATED',
    createdAt: '2026-09-22T18:47:00Z',
    payload: {
      uid: 'bk_1',
      startTime: '2026-09-24T10:00:00Z',
      attendees: [{ email: 'tom@buildrite.example', name: 'Tom Hargreaves' }],
      metadata: { session_id: SESSION, videoCallUrl: 'https://cal.video/x' },
    },
  };

  it('reads a new booking and links it to the session from the metadata', () => {
    expect(readCalWebhook(created)).toEqual({
      uid: 'bk_1',
      status: 'confirmed',
      sessionId: SESSION,
      startsAt: '2026-09-24T10:00:00Z',
      email: 'tom@buildrite.example',
      name: 'Tom Hargreaves',
      rescheduledFrom: null,
    });
  });

  it('keeps a booking whose metadata is missing or not a session id, unlinked', () => {
    expect(
      readCalWebhook({ ...created, payload: { ...created.payload, metadata: null } })?.sessionId,
    ).toBeNull();
    expect(
      readCalWebhook({
        ...created,
        payload: { ...created.payload, metadata: { session_id: "x' or 1=1" } },
      })?.sessionId,
    ).toBeNull();
  });

  it('marks a cancellation, and links a reschedule to the booking it replaces', () => {
    expect(readCalWebhook({ ...created, triggerEvent: 'BOOKING_CANCELLED' })?.status).toBe(
      'cancelled',
    );
    expect(
      readCalWebhook({
        ...created,
        triggerEvent: 'BOOKING_RESCHEDULED',
        payload: { ...created.payload, uid: 'bk_2', rescheduleUid: 'bk_1' },
      }),
    ).toMatchObject({ uid: 'bk_2', status: 'confirmed', rescheduledFrom: 'bk_1' });
  });

  it('ignores events this product does not track, and unreadable bodies', () => {
    expect(readCalWebhook({ ...created, triggerEvent: 'MEETING_STARTED' })).toBeNull();
    expect(readCalWebhook({ triggerEvent: 'BOOKING_CREATED' })).toBeNull();
    expect(readCalWebhook('nonsense')).toBeNull();
  });
});
