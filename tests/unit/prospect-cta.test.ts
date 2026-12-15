import { describe, expect, it } from 'vitest';
import {
  bookLabel,
  choosePrimaryCta,
  offerBookAfterSave,
  replyLabel,
  saveLabel,
  trustItems,
} from '@/lib/landing/cta';
import { normaliseCardLead } from '@/lib/domain/card-lead';

describe('the one dominant action', () => {
  it('leads with the calendar when the rep has one, else saving the contact', () => {
    expect(choosePrimaryCta({ hasBooking: true })).toBe('book');
    expect(choosePrimaryCta({ hasBooking: false })).toBe('save');
  });
  it('replies to the rep when there is no calendar and follow-up is available', () => {
    expect(choosePrimaryCta({ hasBooking: false, canReply: true })).toBe('reply');
    expect(choosePrimaryCta({ hasBooking: false, canReply: false })).toBe('save');
    expect(choosePrimaryCta({ hasBooking: true, canReply: true })).toBe('book');
    expect(replyLabel('Sam')).toBe('Ask Sam to message you');
  });
  it('offers the calendar after a save only when there is one', () => {
    expect(offerBookAfterSave({ hasBooking: true })).toBe(true);
    expect(offerBookAfterSave({ hasBooking: false })).toBe(false);
  });
  it('names the call length only when the rep’s own link says it', () => {
    expect(bookLabel('sam/15min', 'Sam')).toBe('Book a 15-min call');
    expect(bookLabel('sam/30-min-intro', 'Sam')).toBe('Book a 30-min call');
    expect(bookLabel('sam/quick-chat', 'Sam')).toBe('Book a call with Sam');
    expect(bookLabel('sam', 'Sam')).toBe('Book a call with Sam');
  });
  it('labels the save action with the rep’s first name', () => {
    expect(saveLabel('Sam')).toBe('Save Sam’s contact');
  });
});

describe('the trust strip', () => {
  it('has only the privacy facts when the rep set no website', () => {
    expect(trustItems({ first: 'Sam', website: null }).map((i) => i.kind)).toEqual([
      'private',
      'privacy',
    ]);
    expect(trustItems({ first: 'Sam', website: 'javascript:alert(1)' })).toHaveLength(2);
  });
  it('adds the rep’s own site, safely, when set', () => {
    const items = trustItems({ first: 'Sam', website: 'www.buildrite.co.uk' });
    expect(items.at(-1)).toEqual({
      kind: 'website',
      text: 'buildrite.co.uk',
      href: 'https://www.buildrite.co.uk/',
    });
    expect(items[0]).toEqual({ kind: 'private', text: 'Shared with Sam only. Stored securely.' });
  });
});

describe('a lead left on a card', () => {
  const ok = { name: ' Tom Hargreaves ', email: 'Tom@BuildRite.co.uk', consent: true };
  it('needs a name, an email and consent', () => {
    expect(normaliseCardLead(ok)).toEqual({
      name: 'Tom Hargreaves',
      email: 'tom@buildrite.co.uk',
      phone: null,
      company: null,
      note: null,
    });
    expect(normaliseCardLead({ ...ok, name: '' })).toBeNull();
    expect(normaliseCardLead({ ...ok, email: 'not an email' })).toBeNull();
    expect(normaliseCardLead({ ...ok, consent: false })).toBeNull();
    expect(normaliseCardLead({ name: 'T', email: 'a@b.co' })).toBeNull();
  });
  it('accepts optional phone, company and note, and normalises a UK mobile', () => {
    expect(
      normaliseCardLead({
        ...ok,
        phone: '07700 900123',
        company: 'BuildRite',
        note: 'Quote\nplease',
      }),
    ).toMatchObject({ phone: '+447700900123', company: 'BuildRite', note: 'Quote\nplease' });
    expect(normaliseCardLead({ ...ok, phone: '12345' })).toBeNull();
    expect(normaliseCardLead({ ...ok, phone: 'tom@x.co' })).toBeNull();
  });
  it('refuses control characters and unknown fields', () => {
    expect(normaliseCardLead({ ...ok, name: 'Tom\u0000' })).toBeNull();
    expect(normaliseCardLead({ ...ok, note: 'a\u0007b' })).toBeNull();
    expect(normaliseCardLead({ ...ok, extra: 1 })).toBeNull();
  });
});
