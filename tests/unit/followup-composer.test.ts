import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({}) }));

import {
  bestChannel,
  composerContacts,
  handoffBlock,
  handoffHref,
  type ComposerContacts,
} from '@/lib/followup/composer';
import {
  refineDraft,
  refinePrompt,
  revisionFailures,
  type RefineInput,
} from '@/lib/followup/refine';
import { pendingHandoff } from '@/lib/followup/store';
import { dueFollowups } from '@/lib/rep/today';

const session = {
  prospect_email: 'sam@example.com',
  prospect_phone: '+44 7700 900123',
  prospect_submitted_email: null,
  prospect_submitted_phone: null,
};

describe('composer contacts', () => {
  it('offers LinkedIn only for the confirmed profile: never a name search, a stored URL or a requested one', () => {
    const none = composerContacts(session, null, null);
    expect(none.linkedin).toBeNull();
    expect(handoffHref('linkedin', none, 'Hi', null)).toBeNull();
    // A LinkedIn address the prospect gave in a request is not a confirmed profile either.
    const asked = composerContacts(
      session,
      { channel: 'linkedin', contact: 'https://www.linkedin.com/in/namesake' },
      null,
    );
    expect(asked.linkedin).toBeNull();
    const confirmed = composerContacts(session, null, 'https://www.linkedin.com/in/sam-lee');
    expect(confirmed.linkedin).toMatch(/^https:\/\/www\.linkedin\.com\/in\/sam-lee/);
    expect(handoffHref('linkedin', confirmed, 'Hi Sam', null)).toBe(confirmed.linkedin);
  });

  it('rejects addresses with mail-field characters and picks a reachable channel', () => {
    const contacts = composerContacts(
      { ...session, prospect_email: 'sam@example.com?cc=boss@evil.test', prospect_phone: null },
      null,
      null,
    );
    expect(contacts.email).toBeNull();
    expect(bestChannel(contacts, 'email')).toBe('email');
    const reachable = composerContacts(session, null, null);
    expect(bestChannel(reachable, 'linkedin')).toBe('email');
    expect(bestChannel(reachable, 'whatsapp')).toBe('whatsapp');
  });

  it('uses the contact the prospect gave for the channel they asked for', () => {
    const contacts = composerContacts(
      session,
      { channel: 'whatsapp', contact: '+1 415 555 0100' },
      null,
    );
    expect(contacts.whatsapp).toBe('14155550100');
  });
});

describe('hand-off links', () => {
  const contacts: ComposerContacts = {
    email: 'sam@example.com',
    whatsapp: '447700900123',
    sms: '+447700900123',
    linkedin: 'https://www.linkedin.com/in/sam-lee',
  };
  const nasty = 'Hi Sam & co,\nprice?#1 100% <b>"ok"</b>&cc=boss@evil.test&body=pwned';

  it('encodes every character that could add a mail field or end the body', () => {
    const href = handoffHref('email', contacts, nasty, 'Re: A&B?#x=1')!;
    const url = new URL(href);
    expect(url.protocol).toBe('mailto:');
    expect(url.pathname).toBe('sam@example.com');
    expect([...url.searchParams.keys()]).toEqual(['subject', 'body']);
    expect(url.searchParams.get('subject')).toBe('Re: A&B?#x=1');
    expect(url.searchParams.get('body')).toBe(nasty.replace('\n', '\r\n'));
    expect(href).not.toContain('#');
  });

  it('encodes WhatsApp text as one parameter and keeps the number fixed', () => {
    const url = new URL(handoffHref('whatsapp', contacts, nasty, null)!);
    expect(url.host).toBe('wa.me');
    expect(url.pathname).toBe('/447700900123');
    expect([...url.searchParams.keys()]).toEqual(['text']);
    expect(url.searchParams.get('text')).toBe(nasty);
  });

  it('opens Messages without a body (the composer copies it)', () => {
    expect(handoffHref('sms', contacts, nasty, null)).toBe('sms:+447700900123');
  });

  it('blocks LinkedIn over 200 characters and long emails', () => {
    expect(handoffBlock('linkedin', 'x'.repeat(200), null)).toBeNull();
    expect(handoffBlock('linkedin', 'x'.repeat(201), null)).toMatch(/200/);
    expect(handoffHref('linkedin', contacts, 'x'.repeat(201), null)).toBeNull();
    expect(handoffBlock('email', 'word '.repeat(101), 'Hi')).toMatch(/100 words/);
    expect(handoffBlock('email', 'Hi', 's'.repeat(61))).toMatch(/60/);
    expect(handoffBlock('whatsapp', '   ', null)).toMatch(/Write/);
  });
});

describe('refine', () => {
  const input: RefineInput = {
    kind: 'shorter',
    channel: 'linkedin',
    draft:
      'Hi Sam, good to meet you at the Expo. Happy to share how we would approach idle machines. Zaid',
    prospectFirst: 'Sam',
    repFirst: 'Zaid',
    point: null,
  };
  const priv = {
    privateNote: 'his wife is unwell and he hates the new CFO a lot',
    neverMention: ['divorce'],
  };

  it('never puts the private note or never-mention items into the prompt', () => {
    const { instructions, prompt } = refinePrompt({
      ...input,
      kind: 'mention',
      point: 'the March show',
    });
    expect(`${instructions}${prompt}`).not.toMatch(/wife|CFO|divorce/);
    expect(prompt).toContain('the March show');
  });

  it('rejects a revision that echoes the note, invents a price or a link, or drops a name', () => {
    expect(
      revisionFailures('Hi Sam, his wife is unwell and he hates. Zaid', input, priv),
    ).toContain('echoes_note');
    expect(revisionFailures('Hi Sam, only £99 a month. Zaid', input, priv)).toContain(
      'unsupported_price',
    );
    expect(revisionFailures('Hi Sam, see www.x.io. Zaid', input, priv)).toContain('adds_contact');
    expect(revisionFailures('Hi there, short. Zaid', input, priv)).toContain('wrong_name');
    expect(revisionFailures('Hi Sam, sorry about the divorce. Zaid', input, priv)).toContain(
      'private_item',
    );
    expect(
      revisionFailures(
        'Hi Sam, good to meet you at the Expo. Zaid',
        { ...input, kind: 'friendlier' },
        priv,
      ),
    ).toEqual([]);
  });

  it('rejects a shorter rewrite that collapses the message', () => {
    expect(revisionFailures('Hi Sam, free? Zaid', { ...input, kind: 'shorter' }, priv)).toContain(
      'too_short',
    );
  });

  it('keeps the last passing version: a failing or erroring model gives no text', async () => {
    const bad = await refineDraft(input, priv, async () => 'Hi Sam, only £99. Zaid');
    expect(bad).toEqual({ ok: false, reason: expect.stringContaining('unsupported_price') });
    const down = await refineDraft(input, priv, async () => {
      throw new Error('timeout');
    });
    expect(down).toEqual({ ok: false, reason: 'unavailable' });
    const good = await refineDraft(
      { ...input, kind: 'friendlier' },
      priv,
      async () => '"Hi Sam, good to meet you at the Expo. Zaid"',
    );
    expect(good).toEqual({ ok: true, text: 'Hi Sam, good to meet you at the Expo. Zaid' });
  });

  it('enforces both the 120 character and 60 percent floors', () => {
    const longer = { ...input, draft: 'Hi Sam, ' + 'words '.repeat(45) + 'Zaid' };
    expect(revisionFailures('Hi Sam, ' + 'words '.repeat(19) + 'Zaid', longer, priv)).toContain(
      'already_short',
    );
    expect(revisionFailures('Hi Sam, ' + 'words '.repeat(30) + 'Zaid', longer, priv)).not.toContain(
      'already_short',
    );
    expect(revisionFailures('Hi Sam, ' + 'words '.repeat(16) + 'Zaid', input, priv)).toContain(
      'already_short',
    );
  });

  it('refuses Mention without an approved point, without calling the model', async () => {
    const generate = vi.fn();
    expect(await refineDraft({ ...input, kind: 'mention' }, priv, generate)).toEqual({
      ok: false,
      reason: 'no_point',
    });
    expect(generate).not.toHaveBeenCalled();
  });
});

describe('outcomes and reminders', () => {
  it('"Did you send it?" stays until answered, bound to the hand-off, version and channel', () => {
    const at = '2026-12-14T10:00:00Z';
    const handed = {
      id: 'h1',
      kind: 'handed_off',
      draft_version_id: 'v2',
      channel: 'sms',
      created_at: at,
    };
    const want = { handoffId: 'h1', versionId: 'v2', channel: 'sms', at };
    expect(pendingHandoff([handed])).toEqual(want);
    expect(pendingHandoff([{ ...handed, id: 'a', kind: 'not_sent' }, handed])).toBeNull();
    expect(pendingHandoff([{ ...handed, id: 'a', kind: 'marked_sent' }, handed])).toBeNull();
    expect(
      pendingHandoff([
        { id: 'r', kind: 'marked_replied', draft_version_id: null, channel: null, created_at: at },
        handed,
      ]),
    ).toEqual(want);
  });

  it('shows due reminders on Today, oldest first, only for leads on the board, each with its pinned version', () => {
    const now = Date.parse('2026-12-14T12:00:00Z');
    const r = (session_id: string, due_at: string, channel: string, draft_version_id: string) => ({
      session_id,
      due_at,
      channel,
      draft_version_id,
    });
    const items = dueFollowups(
      [
        r('b', '2026-12-14T11:00:00Z', 'email', 'vb'),
        r('a', '2026-12-14T09:00:00Z', 'sms', 'va'),
        r('c', '2026-12-15T09:00:00Z', 'sms', 'vc'),
        r('gone', '2026-12-14T09:00:00Z', 'sms', 'vg'),
      ],
      [
        { id: 'a', prospect_name: 'Sam Lee' },
        { id: 'b', prospect_name: null },
        { id: 'c', prospect_name: 'Later' },
      ],
      now,
    );
    expect(items.map((i) => [i.sessionId, i.name, i.versionId, i.channel])).toEqual([
      ['a', 'Sam Lee', 'va', 'sms'],
      ['b', 'New lead', 'vb', 'email'],
    ]);
  });
});
