import { describe, expect, it } from 'vitest';
import { DEFAULT_FOLLOWUP_PREFS } from '@/lib/domain/followup-prefs';
import { askedWarning, effectiveChannel, followupPath, reachOptions } from '@/lib/domain/reach-by';
import { draftForChannel, fitConnectionNote } from '@/lib/followup/draft';
import { askedCallLines } from '@/lib/rep/call-ask';
import { reachTargets } from '@/lib/rep/reach';

const prefs = { v: 1 as const, channels: ['whatsapp' as const, 'email' as const], phone_off: true };

describe('effectiveChannel', () => {
  it('prefers the prospect ask, then the lead choice, then the first enabled channel', () => {
    expect(effectiveChannel({ asked: 'linkedin', preferred: 'email', prefs })).toBe('linkedin');
    expect(effectiveChannel({ asked: null, preferred: 'email', prefs })).toBe('email');
    expect(effectiveChannel({ asked: null, preferred: null, prefs })).toBe('whatsapp');
    expect(effectiveChannel({ asked: null, preferred: null, prefs: DEFAULT_FOLLOWUP_PREFS })).toBe(
      'linkedin',
    );
    expect(
      effectiveChannel({ asked: null, preferred: null, prefs: { ...prefs, channels: [] } }),
    ).toBeNull();
  });
});

describe('reachOptions', () => {
  it('lists only the enabled channels and labels the asked one', () => {
    const rows = reachOptions(DEFAULT_FOLLOWUP_PREFS, 'linkedin', 'Mei');
    expect(rows.map((r) => r.channel)).toEqual(['linkedin', 'whatsapp', 'email']);
    expect(rows[0]!.askedNote).toBe('Mei asked for LinkedIn');
    expect(rows[1]!.askedNote).toBeNull();
    expect(askedWarning('Mei', 'linkedin')).toBe(
      'Mei asked for LinkedIn. Only switch if they have agreed to another channel.',
    );
  });
  it('keeps a channel they asked for even when the rep switched it off', () => {
    expect(reachOptions(prefs, 'call', 'Diego').map((r) => r.channel)).toEqual([
      'call',
      'whatsapp',
      'email',
    ]);
  });
});

describe('LinkedIn note', () => {
  const input = {
    prospectName: 'Mei Lin',
    repFullName: 'Sam Okoro',
    eventName: 'Fleet Summit Dubai',
    problem: 'Idle machines',
    businessName: 'Fieldline',
  };
  it('is at most 200 characters and never ends mid-word', () => {
    const long = `${'word '.repeat(60)}end`;
    const out = fitConnectionNote(long);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith('…')).toBe(true);
    expect(long.startsWith(out.slice(0, -1))).toBe(true);
    expect(long[out.length - 1]).toBe(' ');
    const sentences = 'One two three four five six seven eight nine ten eleven twelve. '.repeat(6);
    const kept = fitConnectionNote(sentences);
    expect(kept.length).toBeLessThanOrEqual(200);
    expect(kept.endsWith('.')).toBe(true);
    expect(fitConnectionNote('Short note.')).toBe('Short note.');
  });
  it('fits the composed draft and keeps the private note out of every draft', () => {
    const channels = ['linkedin', 'whatsapp', 'email'] as const;
    const withNote = { ...input, problem: 'x'.repeat(400), memorable_info: 'SECRET-NOTE' };
    for (const channel of channels) {
      const draft = draftForChannel(channel, withNote)!;
      expect(draft.text).not.toContain('SECRET-NOTE');
    }
    expect(draftForChannel('linkedin', withNote)!.text.length).toBeLessThanOrEqual(200);
    expect(draftForChannel('call', input)).toBeNull();
  });
});

describe('reachTargets', () => {
  const session = {
    prospect_name: 'Mei Lin',
    linkedin_url: null,
    prospect_email: 'mei@example.com',
    prospect_phone: '+971501234567',
    prospect_submitted_email: null,
    prospect_submitted_phone: null,
  };
  const draftInput = {
    prospectName: 'Mei Lin',
    repFullName: 'Sam Okoro',
    eventName: null,
    problem: null,
    businessName: null,
  };
  it('builds one ready link per channel, preferring what the prospect gave', () => {
    const t = reachTargets(
      session,
      { channel: 'linkedin', contact: 'https://www.linkedin.com/in/mei-lin' },
      draftInput,
    );
    expect(t.linkedin.href).toBe('https://www.linkedin.com/in/mei-lin');
    expect(t.linkedin.search).toBeUndefined();
    expect(t.whatsapp.href).toMatch(/^https:\/\/wa\.me\/971501234567\?text=Hi%20Mei/);
    expect(t.email.href).toMatch(/^mailto:mei@example\.com\?subject=.*&body=Hi%20Mei/);
    expect(t.call.href).toBe('tel:+971501234567');
  });
  it('falls back to a LinkedIn search for the name when there is no profile link', () => {
    const t = reachTargets(session, null, draftInput);
    expect(t.linkedin).toMatchObject({
      href: 'https://www.linkedin.com/search/results/people/?keywords=Mei%20Lin',
      search: true,
    });
  });
});

describe('askedCallLines', () => {
  it('shows best time and the Phone-off line only when they apply', () => {
    expect(askedCallLines({ bestTime: 'Today', phoneOff: true, first: 'Diego' })).toEqual([
      'Best time: Today',
      'Phone is off in your channels. Diego asked for a call, so it stays here.',
    ]);
    expect(askedCallLines({ bestTime: null, phoneOff: false, first: 'Diego' })).toEqual([]);
  });
});

describe('followupPath', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const request = '22222222-2222-4222-8222-222222222222';
  it('completes the open request when the rep marks an ask sent', () => {
    expect(followupPath(id, 'sent', request)).toBe(`/api/sessions/${id}/requests/${request}/done`);
  });
  it('keeps the generic send for a follow-up nobody asked for, and met in person', () => {
    expect(followupPath(id, 'sent', null)).toBe(`/api/sessions/${id}/followup/sent`);
    expect(followupPath(id, 'met', request)).toBe(`/api/sessions/${id}/followup/met`);
  });
});
