import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  env: { NEXT_PUBLIC_APP_URL: 'https://app.example', FOLLOWUP_COMPOSER_ENABLED: false },
  session: vi.fn(),
  readVersion: vi.fn(),
  saveVersion: vi.fn(),
  recordEvent: vi.fn(),
  recordHandoff: vi.fn(),
  setReminder: vi.fn(),
  undoReplied: vi.fn(),
  generateText: vi.fn(),
  handoffOpen: vi.fn(),
  requests: vi.fn(),
  doubted: vi.fn(),
  spend: vi.fn(),
}));
vi.mock('@/lib/env', () => ({ env: m.env }));
vi.mock('@/lib/db/server', () => ({
  getRep: async () => ({ userId: 'u', confirmedEmail: 'a@b.test' }),
}));
vi.mock('@/lib/auth/approval', () => ({ repMayUseApp: async () => true }));
vi.mock('@/lib/db/requests', () => ({ listProspectRequests: m.requests }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({}) }));
vi.mock('@/lib/db/rep', () => ({
  getSessionForRep: m.session,
  getEvent: async () => ({ name: 'Plant Expo' }),
  getProfile: async () => ({ full_name: 'Zaid H' }),
  getBusinessProfile: async () => null,
}));
vi.mock('@/lib/followup/store', () => ({
  readVersion: m.readVersion,
  saveVersion: m.saveVersion,
  recordEvent: m.recordEvent,
  recordHandoff: m.recordHandoff,
  setReminder: m.setReminder,
  undoReplied: m.undoReplied,
  handoffOpen: m.handoffOpen,
  cancelReminder: vi.fn(),
}));
vi.mock('@/lib/enrich/person/store', () => ({ linkedinDoubted: m.doubted }));
vi.mock('@/lib/followup/spend', () => ({ spendRefine: m.spend }));
vi.mock('@/lib/ai/models', () => ({ chatUsesMock: () => false, modelFor: () => ({ model: {} }) }));
vi.mock('ai', () => ({ generateText: m.generateText }));

import { POST } from '@/app/api/sessions/[id]/followup/compose/route';

const id = '11111111-1111-4111-8111-111111111111';
const version = '22222222-2222-4222-8222-222222222222';
const call = (body: unknown) =>
  POST(
    new Request('http://t/x', {
      method: 'POST',
      headers: { origin: 'https://app.example', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );

const lead = {
  id,
  status: 'active',
  event_id: 'e',
  prospect_name: 'Sam Lee',
  problems: ['Idle machines'],
  custom_problems: [],
  memorable_info: 'PRIVATE: his wife is unwell',
  research: null,
  prospect_email: 'sam@example.com',
  prospect_phone: '+447700900123',
  prospect_submitted_email: null,
  prospect_submitted_phone: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  m.env.FOLLOWUP_COMPOSER_ENABLED = true;
  m.session.mockResolvedValue(lead);
  m.saveVersion.mockResolvedValue(version);
  m.recordEvent.mockResolvedValue('ev');
  m.recordHandoff.mockResolvedValue('ev');
  m.handoffOpen.mockResolvedValue('open');
  m.requests.mockResolvedValue([]);
  m.doubted.mockResolvedValue(false);
  m.spend.mockResolvedValue(null);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('POST /api/sessions/[id]/followup/compose', () => {
  it('is 404 with the kill switch off, before any read or write', async () => {
    m.env.FOLLOWUP_COMPOSER_ENABLED = false;
    const response = await call({ action: 'ai', channel: 'email' });
    expect(response.status).toBe(404);
    expect(m.session).not.toHaveBeenCalled();
    expect(m.saveVersion).not.toHaveBeenCalled();
  });

  it('never sends the rep’s own words to a model', async () => {
    m.readVersion.mockResolvedValue({
      id: version,
      channel: 'email',
      origin: 'own',
      body: 'My own words',
      subject: null,
    });
    const response = await call({ action: 'refine', versionId: version, kind: 'shorter' });
    expect(response.status).toBe(422);
    expect(m.generateText).not.toHaveBeenCalled();
  });

  it('refines an AI version without the private note, and keeps the last version on failure', async () => {
    const draft =
      'Hi Sam,\n\nGood to meet you at Plant Expo. Would one day next week work?\n\nZaid';
    m.readVersion.mockResolvedValue({
      id: version,
      channel: 'email',
      origin: 'ai',
      body: draft,
      subject: 'Hi',
    });
    m.generateText.mockResolvedValueOnce({ text: 'Hi Sam, his wife is unwell, sorry. Zaid' });
    expect((await call({ action: 'refine', versionId: version, kind: 'friendlier' })).status).toBe(
      422,
    );
    expect(JSON.stringify(m.generateText.mock.calls)).not.toContain('PRIVATE');
    expect(m.saveVersion).not.toHaveBeenCalled();

    m.generateText.mockResolvedValueOnce({
      text: 'Hi Sam, great to meet you at Plant Expo. Would one day next week work? Zaid',
    });
    const ok = await call({ action: 'refine', versionId: version, kind: 'friendlier' });
    expect(ok.status).toBe(200);
    expect(m.saveVersion).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'ai', channel: 'email' }),
    );
  });

  it('refuses Mention when there is no approved point', async () => {
    m.readVersion.mockResolvedValue({
      id: version,
      channel: 'sms',
      origin: 'ai',
      body: 'Hi Sam',
      subject: null,
    });
    expect((await call({ action: 'refine', versionId: version, kind: 'mention' })).status).toBe(
      422,
    );
    expect(m.generateText).not.toHaveBeenCalled();
  });

  it('refuses own LinkedIn text over 200 characters', async () => {
    const response = await call({ action: 'own', channel: 'linkedin', body: 'x'.repeat(201) });
    expect(response.status).toBe(422);
    expect(m.saveVersion).not.toHaveBeenCalled();
  });

  it('needs a version to hand off and a hand-off to answer, and records replied without either', async () => {
    expect((await call({ action: 'event', kind: 'handed_off' })).status).toBe(400);
    expect((await call({ action: 'event', kind: 'marked_sent' })).status).toBe(400);
    expect((await call({ action: 'event', kind: 'marked_sent', versionId: version })).status).toBe(
      400,
    );
    expect((await call({ action: 'event', kind: 'marked_replied' })).status).toBe(200);
    expect(m.recordEvent).toHaveBeenCalledWith(id, 'u', 'marked_replied', null, null);
  });

  it('answers a hand-off by its id, never by a version', async () => {
    const handoff = '33333333-3333-4333-8333-333333333333';
    expect((await call({ action: 'event', kind: 'marked_sent', handoffId: handoff })).status).toBe(
      200,
    );
    expect(m.recordEvent).toHaveBeenCalledWith(id, 'u', 'marked_sent', null, handoff);
  });
});

describe('hand-off recheck', () => {
  const stored = (channel: string) =>
    m.readVersion.mockResolvedValue({
      id: version,
      channel,
      origin: 'ai',
      body: 'Hi Sam',
      subject: null,
    });

  const ask = {
    id: '33333333-3333-4333-8333-333333333333',
    channel: 'email',
    contact: lead.prospect_email,
  };
  const replaced = { ...ask, id: '44444444-4444-4444-8444-444444444444' };
  const handoff = (action: string) => ({
    action,
    ...(action === 'event' ? { kind: 'handed_off' } : {}),
    versionId: version,
  });

  describe.each(['handoff', 'event'])('%s ask guard', (action) => {
    it.each([
      { change: 'withdrawn', current: null, expectedAsk: ask },
      { change: 'replaced at the same address', current: replaced, expectedAsk: ask },
      {
        change: 'changed contact',
        current: { ...ask, contact: 'new@example.com' },
        expectedAsk: ask,
      },
      { change: 'new ask', current: ask, expectedAsk: null },
    ])('rejects a $change', async ({ current, expectedAsk }) => {
      stored('email');
      m.requests.mockResolvedValue(current ? [current] : []);
      const response = await call({ ...handoff(action), expectedAsk });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: 'ask_changed' });
      expect(m.recordHandoff).not.toHaveBeenCalled();
    });

    it('requires an explicit snapshot and accepts a matching ask', async () => {
      stored('email');
      m.requests.mockResolvedValue([ask]);
      expect((await call(handoff(action))).status).toBe(400);
      expect((await call({ ...handoff(action), expectedAsk: ask })).status).toBe(200);
      if (action === 'event') expect(m.recordHandoff).toHaveBeenCalledWith(id, 'u', version, ask);
    });
  });

  it.each(['handoff', 'event'])(
    'refuses an opted-out, replied or booked lead: %s',
    async (action) => {
      stored('email');
      m.handoffOpen.mockResolvedValue('closed');
      const body = { ...handoff(action), expectedAsk: null };
      expect((await call(body)).status).toBe(409);
      expect(m.recordHandoff).not.toHaveBeenCalled();
    },
  );

  it.each([
    { result: 'closed', code: 'followup_closed' },
    { result: 'ask_changed', code: 'ask_changed' },
  ])('reports $code if the change happened just before logging', async ({ result, code }) => {
    stored('email');
    m.recordHandoff.mockResolvedValueOnce(result);
    const response = await call({ ...handoff('event'), expectedAsk: null });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: code });
  });

  it('hands LinkedIn off to the link the rep saved, unless a lookup shows another name', async () => {
    stored('linkedin');
    const refused = async () => {
      for (const action of ['handoff', 'event']) {
        const response = await call({ ...handoff(action), expectedAsk: null });
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ error: 'linkedin_unconfirmed' });
      }
      expect(m.recordHandoff).not.toHaveBeenCalled();
    };
    await refused(); // no link saved
    m.session.mockResolvedValue({ ...lead, linkedin_url: 'https://example.com/in/sam-lee' });
    await refused(); // not LinkedIn
    // Scanned from their phone, no name typed and no paid lookup.
    const scanned = {
      ...lead,
      prospect_name: null,
      linkedin_url: 'https://uk.linkedin.com/in/sam-lee?x=1',
    };
    m.session.mockResolvedValue(scanned);
    m.doubted.mockResolvedValue(true);
    await refused();

    m.doubted.mockResolvedValue(false);
    const ok = await call({ ...handoff('handoff'), expectedAsk: null });
    expect(await ok.json()).toMatchObject({
      ok: true,
      contacts: { linkedin: 'https://www.linkedin.com/in/sam-lee' },
    });
    expect(m.recordHandoff).not.toHaveBeenCalled(); // the check alone logs nothing
    expect((await call({ ...handoff('event'), expectedAsk: null })).status).toBe(200);
    expect(m.recordHandoff).toHaveBeenCalledWith(id, 'u', version, null);
  });

  it.each(['email', 'whatsapp', 'sms'])(
    'returns current contact for %s on the logged hand-off',
    async (channel) => {
      stored(channel);
      m.session.mockResolvedValue({
        ...lead,
        prospect_email: 'new@example.com',
        prospect_phone: '+447700900555',
      });
      const response = await call({ ...handoff('event'), expectedAsk: null });
      expect(response.status).toBe(200);
      const { contacts } = await response.json();
      expect(contacts[channel]).toBe(
        channel === 'email'
          ? 'new@example.com'
          : channel === 'sms'
            ? '+447700900555'
            : '447700900555',
      );
    },
  );

  it('does not check LinkedIn for other channels, and 404s a version that is not this lead’s', async () => {
    stored('whatsapp');
    expect((await call({ ...handoff('handoff'), expectedAsk: null })).status).toBe(200);
    expect(m.doubted).not.toHaveBeenCalled();
    m.readVersion.mockResolvedValue(null);
    expect((await call({ ...handoff('handoff'), expectedAsk: null })).status).toBe(404);
  });
});

describe('refine safety and spend', () => {
  const stored = (body: string) =>
    m.readVersion.mockResolvedValue({
      id: version,
      channel: 'email',
      origin: 'ai',
      body,
      subject: 'Hi',
    });

  it('never lets the rep’s problem text reach the model through the draft', async () => {
    m.session.mockResolvedValue({
      ...lead,
      problems: [],
      custom_problems: 'Our Zebra-Quartz line jams',
    });
    stored(
      'Hi Sam,\n\nGood to meet you at Plant Expo. You mentioned our zebra-quartz line jams. Would one day next week work?\n\nZaid',
    );
    m.generateText.mockResolvedValue({
      text: 'Hi Sam, good to meet you at Plant Expo. Would one day next week work? Zaid',
    });
    await call({ action: 'refine', versionId: version, kind: 'shorter' });
    const sent = JSON.stringify(m.generateText.mock.calls).toLowerCase();
    expect(m.generateText).toHaveBeenCalledTimes(1);
    expect(sent).not.toContain('zebra');
    expect(sent).toContain('plant expo');
  });

  it('excludes an old truncated problem even after custom problems are cleared', async () => {
    m.session.mockResolvedValue({ ...lead, problems: [], custom_problems: null });
    m.readVersion.mockResolvedValue({
      id: version,
      channel: 'linkedin',
      origin: 'ai',
      body: 'Hi Sam, secret zebra quartz partial…',
      subject: null,
    });
    m.generateText.mockResolvedValue({ text: 'Hi Sam, good to meet you at Plant Expo. Zaid' });
    await call({ action: 'refine', versionId: version, kind: 'shorter' });
    expect(JSON.stringify(m.generateText.mock.calls).toLowerCase()).not.toContain('zebra');
  });

  it('chains a trusted revision using its current body', async () => {
    const body = 'Hi Sam, lovely speaking with you at Plant Expo. Would next week work? Zaid';
    m.readVersion.mockResolvedValue({
      id: version,
      channel: 'email',
      origin: 'ai',
      body,
      subject: 'Hi',
      gate_status: 'model_safe',
    });
    m.generateText.mockResolvedValue({
      text: 'Hi Sam, lovely speaking with you at Plant Expo. Would next week work? Zaid',
    });
    expect((await call({ action: 'refine', versionId: version, kind: 'friendlier' })).status).toBe(
      200,
    );
    expect(m.generateText.mock.calls[0]![0].prompt).toContain(body);
    expect(m.saveVersion).toHaveBeenCalledWith(expect.objectContaining({ modelSafe: true }));
  });

  it('keeps Mention off even when the plan holds usable context', async () => {
    m.session.mockResolvedValue({
      ...lead,
      research: {
        plan: {
          problem: 'p',
          why_now: null,
          constraints: [],
          best_service: 's',
          angle: 'a',
          usable_context: ['They opened a plant in Leeds'],
          never_mention: [],
          intent: 'high',
          next_step: 'n',
        },
      },
    });
    stored('Hi Sam');
    expect((await call({ action: 'refine', versionId: version, kind: 'mention' })).status).toBe(
      422,
    );
    expect(m.generateText).not.toHaveBeenCalled();
    expect(m.spend).not.toHaveBeenCalled();
  });

  it('stops at the spend cap with the rep’s message, before any model call', async () => {
    stored('Hi Sam');
    const { NextResponse } = await import('next/server');
    m.spend.mockResolvedValue(
      NextResponse.json({ error: 'daily_limit', message: 'Daily limit reached.' }, { status: 429 }),
    );
    const response = await call({ action: 'refine', versionId: version, kind: 'shorter' });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ message: 'Daily limit reached.' });
    expect(m.generateText).not.toHaveBeenCalled();
    expect(m.saveVersion).not.toHaveBeenCalled();
  });
});

describe('reminders and ownership', () => {
  it('undoes replied only through the owned-lead operation', async () => {
    m.undoReplied.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await call({ action: 'undo_replied' })).status).toBe(200);
    expect(m.undoReplied).toHaveBeenCalledWith(id, 'u');
    expect((await call({ action: 'undo_replied' })).status).toBe(409);
  });
  it('validates the reminder time and zone, and reports a closed lead', async () => {
    const soon = new Date(Date.now() + 3_600_000).toISOString();
    expect(
      (await call({ action: 'remind', versionId: version, dueAt: soon, timezone: 'Mars/Base' }))
        .status,
    ).toBe(400);
    expect(
      (
        await call({
          action: 'remind',
          versionId: version,
          dueAt: '2020-01-01T00:00:00Z',
          timezone: 'Europe/London',
        })
      ).status,
    ).toBe(400);
    m.setReminder.mockResolvedValueOnce('closed');
    expect(
      (await call({ action: 'remind', versionId: version, dueAt: soon, timezone: 'Europe/London' }))
        .status,
    ).toBe(409);
  });

  it('is 404 for a lead that is not the rep’s', async () => {
    m.session.mockResolvedValue(null);
    expect((await call({ action: 'ai', channel: 'email' })).status).toBe(404);
  });
});
