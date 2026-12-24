import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import DashboardPage from '@/app/(app)/dashboard/page';
import CardsPage from '@/app/(app)/cards/page';
import EventsPage from '@/app/(app)/events/page';
import EventResultsPage from '@/app/(app)/events/[id]/results/page';
import { PortfolioRing } from '@/app/(app)/settings/setup-elements';
import SettingsPage from '@/app/(app)/settings/page';
import PublicCardPage from '@/app/(app)/settings/card/page';
import { verifyCardTap } from '@/lib/ops/verify';
import {
  getBusinessProfile,
  getEvent,
  getProfile,
  getSessionForRep,
  getSetupProgress,
  listEvents,
  listEventCountSessions,
  listEventDetailSessions,
  listFollowups,
  listPlaybookProblems,
  listSessions,
} from '@/lib/db/rep';
import { eventResults } from '@/lib/domain/event-results';
import { eventFunnel } from '@/lib/rep/event-detail';
import styles from '@/app/(app)/signal.module.css';

const from = vi.hoisted(() => vi.fn());
const listCardLeads = vi.hoisted(() => vi.fn());
const resultsForEvent = vi.hoisted(() => vi.fn());
const flags = vi.hoisted(() => ({ ONBOARDING_ENABLED: false }));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ from }) }));
vi.mock('@/lib/db/server', () => ({ requireRep: async () => ({ userId: 'rep' }) }));
vi.mock('@/lib/env', () => ({ env: flags }));
vi.mock('@/lib/auth/staff', () => ({ getStaff: async () => null }));
vi.mock('@/lib/db/card-leads', () => ({ listCardLeads }));
vi.mock('@/lib/db/results', () => ({ resultsForEvent }));
vi.mock('@/lib/ops/audit', () => ({ audit: async () => undefined }));
vi.mock('@/lib/db/bookings', () => ({ listUpcomingBookings: async () => [] }));
vi.mock('@/lib/db/removals', () => ({ listProspectRemovals: async () => [] }));
vi.mock('@/lib/db/requests', () => ({ listProspectRequests: async () => [] }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  redirect: (url: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;${url}` });
  },
}));
vi.mock('@/app/(app)/settings/theme-picker', () => ({ ThemePicker: () => null }));

const failed = { data: null, error: { message: 'database unavailable' } };
const empty = { data: null, count: 0, error: null };

function builder(result: { data: unknown; error: { message: string } | null }) {
  const chain: Record<string, unknown> = {};
  for (const method of [
    'select',
    'update',
    'eq',
    'in',
    'or',
    'not',
    'neq',
    'is',
    'order',
    'range',
    'limit',
    'returns',
  ]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.maybeSingle = () => Promise.resolve(result);
  chain.throwOnError = async () => {
    if (result.error) throw new Error(result.error.message);
    return result;
  };
  chain.then = (resolve: (value: typeof result) => unknown) =>
    Promise.resolve(result).then(resolve);
  return chain;
}

beforeEach(() => {
  flags.ONBOARDING_ENABLED = false;
  from.mockReset().mockImplementation(() => builder(empty));
  listCardLeads.mockReset().mockResolvedValue([]);
});

describe('rep reads', () => {
  it.each([
    ['events', () => listEvents('rep')],
    ['playbook problems', () => listPlaybookProblems('rep')],
    ['event', () => getEvent('rep', 'event')],
    ['sessions', () => listSessions('rep')],
    ['event count sessions', () => listEventCountSessions('rep')],
    ['session', () => getSessionForRep('rep', 'session')],
    ['profile', () => getProfile('rep')],
    ['business profile', () => getBusinessProfile('rep')],
    ['follow-ups', () => listFollowups('rep')],
  ] as const)('throws when loading %s fails', async (_label, load) => {
    from.mockImplementation(() => builder(failed));
    await expect(load()).rejects.toThrow('database unavailable');
  });

  it('reads event count sessions beyond the first page with the same scope', async () => {
    const fullPage = Array.from({ length: 500 }, (_, i) => ({
      id: String(i + 1),
      rep_pitch: ' ',
    }));
    const first = builder({ data: fullPage, error: null });
    const second = builder({ data: [{ id: '501', rep_pitch: 'My note' }], error: null });
    first.eq = vi.fn(() => first);
    second.eq = vi.fn(() => second);
    second.gt = vi.fn(() => second);
    from.mockReturnValueOnce(first).mockReturnValueOnce(second);

    const sessions = await listEventCountSessions('rep', 'event');
    expect(sessions).toHaveLength(501);
    expect(sessions[0]).toMatchObject({ id: '1', has_rep_pitch: false });
    expect(sessions[500]).toMatchObject({ id: '501', has_rep_pitch: true });
    expect(second.gt).toHaveBeenCalledWith('id', '500');
    for (const query of [first, second]) {
      expect(query.eq).toHaveBeenCalledWith('user_id', 'rep');
      expect(query.eq).toHaveBeenCalledWith('event_id', 'event');
      expect(query.eq).toHaveBeenCalledWith('status', 'active');
    }
  });

  it('feeds the event funnel the rep-pitch flag from the real detail projection', async () => {
    const row = {
      id: 's1',
      event_id: 'event',
      card_id: 'card',
      registered_at: '2026-12-10T09:00:00Z',
      details_completed_at: '2026-12-10T09:05:00Z',
      first_viewed_at: null,
      problems: ['pricing'],
      custom_problems: null,
      enrichment_status: 'processing',
      details_revision: 1,
      pitch_approved_revision: null,
      rep_pitch: 'In my own words',
      bookings: [],
      cards: {
        status: 'active',
        written_at: null,
        verified_at: null,
        screen_issued_at: null,
        prospect_details_removed: false,
      },
    };
    from.mockReturnValueOnce(builder({ data: [row], error: null }));
    const sessions = await listEventDetailSessions('rep', 'event');
    expect(sessions[0]).toMatchObject({ has_rep_pitch: true });
    expect(sessions[0]).not.toHaveProperty('rep_pitch');
    // Review before live is on and nothing is approved, yet their own words go live.
    expect(eventFunnel(sessions, true)).toMatchObject({ live: 1, held: 0 });
  });

  it.each([false, true])(
    'removes identity source data from session lists (board: %s)',
    async (board) => {
      const row = {
        id: 's1',
        prospect_name: 'Corrected',
        prospect_company: null,
        prospect_form_answers: [
          { label: 'Name', value: 'Original' },
          { label: 'Company', value: 'Acme' },
        ],
        card_leads: [{ name: 'Visitor', company: 'Visitor Co' }],
        rep_pitch: null,
        prospect_requests: [],
      };
      from.mockReturnValueOnce(builder({ data: [row], error: null }));
      const [session] = board
        ? await listSessions('rep', { board: true })
        : await listSessions('rep');
      expect(session).toMatchObject({ prospect_name: 'Corrected', prospect_company: 'Acme' });
      expect(session).not.toHaveProperty('prospect_form_answers');
      expect(session).not.toHaveProperty('card_leads');
    },
  );

  it('reads all board pages and flags only open replies within the rep’s active sessions', async () => {
    const rows = Array.from({ length: 500 }, (_, index) => ({
      id: String(index + 1),
      rep_pitch: null,
      prospect_requests: [
        { status: index % 2 ? 'withdrawn' : 'done', created_at: '2026-12-08T12:30:00Z' },
      ],
    }));
    const first = builder({ data: rows, error: null });
    const last = builder({
      data: [
        {
          id: '501',
          rep_pitch: null,
          prospect_requests: [
            { status: 'done', created_at: '2026-12-08T12:30:00Z' },
            { status: 'open', channel: 'call', created_at: '2026-12-08T12:00:00Z' },
          ],
        },
      ],
      error: null,
    });
    last.gt = vi.fn(() => last);
    from.mockReturnValueOnce(first).mockReturnValueOnce(last);

    const sessions = await listSessions('rep', { board: true });
    expect(sessions).toHaveLength(501);
    expect(sessions[0]).toMatchObject({ id: '1', openRequest: null });
    expect(sessions[1]).toMatchObject({ id: '2', openRequest: null });
    expect(sessions[500]).toMatchObject({
      id: '501',
      openRequest: { channel: 'call', created_at: '2026-12-08T12:00:00Z' },
    });
    expect(last.gt).toHaveBeenCalledWith('id', '500');
    for (const query of [first, last]) {
      expect(query.eq).toHaveBeenCalledWith('user_id', 'rep');
      expect(query.eq).toHaveBeenCalledWith('status', 'active');
      expect(query.eq).toHaveBeenCalledWith('prospect_requests.status', 'open');
      expect(query.is).toHaveBeenCalledWith('erasure_requested_at', null);
    }
  });

  it('moves the scoped Needs You link into Results and handles an invalid rep timezone', async () => {
    const id = 'd0593ee1-abce-40b2-98df-5a789d1dc5d8';
    const event = { id, name: 'Conference', event_date: '2026-12-08' };
    const session = {
      event_id: id,
      details_completed_at: null,
      enrichment_status: 'pending',
      bookings: [],
      prospect_requests: [],
    };
    const list = builder({ data: [event], error: null });
    const detail = builder({ data: event, error: null });
    const eventReads = [list, detail];
    from.mockImplementation((table) => {
      if (table === 'events') return eventReads.shift();
      return builder({
        data: table === 'profiles' ? { timezone: 'Invalid/Zone' } : [session],
        error: null,
      });
    });
    resultsForEvent.mockResolvedValueOnce({
      event,
      results: eventResults({ sessions: [], events: [], bookings: [], ratings: [] }),
    });

    const pages = await Promise.all([
      EventsPage(),
      EventResultsPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }),
    ]);
    const resultsHtml = renderToStaticMarkup(pages[1]);
    expect(resultsHtml).toContain(
      `class="${styles.roundControl}" aria-label="Back to Events" href="/events"`,
    );
    expect(renderToStaticMarkup(pages[0])).not.toContain('to fix');
    expect(resultsHtml).toContain(
      `class="${styles.toFix} ${styles.attention}" href="/people?event=${id}&amp;filter=needs-you"`,
    );
    expect(resultsHtml).toContain('1 to fix');
    expect(resultsHtml).toContain('1 missing note');
  });

  it.each(['profiles', 'business_profiles', 'playbook_entries', 'sessions'])(
    'throws on a failed %s query while loading setup progress',
    async (table) => {
      from.mockImplementation((name) => builder(name === table ? failed : empty));
      await expect(getSetupProgress('rep')).rejects.toThrow('database unavailable');
    },
  );

  it.each([
    { tagline: ' ', services: [' '], pitch: ' ', business: false },
    { tagline: ' Service studio ', services: [' '], pitch: ' ', business: true },
    { tagline: ' ', services: [' Consulting '], pitch: ' ', business: true },
    { tagline: ' ', services: [' '], pitch: ' Ask me about setup ', business: true },
  ])('derives setup progress from trimmed profile and business fields ($#)', async (input) => {
    const profile = { photo_url: ' ', booking_url: 'invalid', pitch_hook: input.pitch };
    from.mockImplementation((table) =>
      table === 'business_profiles'
        ? builder({ data: { tagline: input.tagline, services: input.services }, error: null })
        : builder(empty),
    );
    await expect(getSetupProgress('rep', profile)).resolves.toEqual({
      photo: false,
      business: input.business,
      booking: false,
      playbook: false,
      tapTested: false,
    });
    expect(from).not.toHaveBeenCalledWith('profiles');
  });

  it.each([{ id: 'physical-session' }, { id: 'phone-qr-session' }])(
    'treats $id as a tap test without filtering by card type',
    async (registration) => {
      const playbook = builder({ data: [{ id: 'entry' }], error: null });
      const sessions = builder({ data: [registration], error: null });
      from.mockImplementation((table) =>
        table === 'playbook_entries' ? playbook : table === 'sessions' ? sessions : builder(empty),
      );
      await expect(
        getSetupProgress('rep', {
          photo_url: ' https://example.test/photo ',
          booking_url: ' https://cal.com/rep/intro ',
          pitch_hook: null,
        }),
      ).resolves.toMatchObject({ playbook: true, tapTested: true, photo: true, booking: true });
      for (const query of [playbook, sessions]) {
        expect(query.select).toHaveBeenCalledWith('id');
        expect(query.eq).toHaveBeenCalledExactlyOnceWith('user_id', 'rep');
        expect(query.limit).toHaveBeenCalledWith(1);
      }
    },
  );

  /** Walks a React element tree: text nodes, and a `panel:<label>` for each PanelError. */
  function collect(node: unknown, out: string[] = []): string[] {
    if (typeof node === 'string') out.push(node);
    else if (Array.isArray(node)) node.forEach((child) => collect(child, out));
    else if (node && typeof node === 'object' && 'props' in node) {
      const { type, props } = node as {
        type: { name?: string } | string;
        props: { label?: string; children?: unknown };
      };
      if (typeof type === 'function' && type.name === 'PanelError')
        out.push(`panel:${props.label}`);
      collect(props.children, out);
    }
    return out;
  }

  const renderDashboard = () =>
    DashboardPage({ searchParams: Promise.resolve({}), params: Promise.resolve({}) });

  it.each([
    ['profiles', { bio: 'Fleet advisor' }],
    ['profiles', { linkedin_url: 'https://www.linkedin.com/in/made-up-rep' }],
    ['profiles', { phone: '+442079460000' }],
    ['profiles', { contact_email: 'maya@example.test' }],
    ['business_profiles', { company_name: 'Northwind', tagline: null, services: [] }],
    ['knowledge_base', { user_id: 'rep' }],
    ['showcase_items', { user_id: 'rep' }],
  ])('keeps a rep with only %s data on Today (%#)', async (table, data) => {
    flags.ONBOARDING_ENABLED = true;
    from.mockImplementation((name) => builder(name === table ? { data, error: null } : empty));
    await expect(renderDashboard()).resolves.toBeDefined();
  });

  it('still sends a new rep to Welcome when setup is enabled', async () => {
    flags.ONBOARDING_ENABLED = true;
    await expect(renderDashboard()).rejects.toMatchObject({ digest: 'NEXT_REDIRECT;/welcome' });
  });

  it('links to the setup checklist using the profile already loaded for the board', async () => {
    const html = renderToStaticMarkup(await renderDashboard());
    expect(html).toContain('Finish your setup');
    expect(html).not.toContain('All clear');
    expect(from.mock.calls.filter(([table]) => table === 'profiles')).toHaveLength(1);
    expect(from).toHaveBeenCalledWith('business_profiles');
  });

  it('keeps the default follow-up panel on the active event while loading the full board', async () => {
    const eventId = 'd0593ee1-abce-40b2-98df-5a789d1dc5d8';
    const events = builder({
      data: [
        { id: eventId, name: 'Today’s Expo', event_date: new Date().toISOString().slice(0, 10) },
      ],
      error: null,
    });
    const board = builder(empty);
    const followups = builder(empty);
    const reads = [board, builder(empty)];
    from.mockImplementation((table) => {
      if (table === 'events') return events;
      if (table === 'followup_drafts') return followups;
      return table === 'sessions' ? reads.shift() : builder(empty);
    });

    await renderDashboard();
    expect(board.eq).not.toHaveBeenCalledWith('event_id', eventId);
    expect(followups.eq).toHaveBeenCalledWith('sessions.event_id', eventId);
  });

  it('sends a legacy /dashboard?event= link to that event on People', async () => {
    await expect(
      DashboardPage({
        searchParams: Promise.resolve({ event: 'd0593ee1-abce-40b2-98df-5a789d1dc5d8' }),
        params: Promise.resolve({}),
      }),
    ).rejects.toMatchObject({ digest: expect.stringContaining('/people?event=d0593ee1') });
  });

  it('shows the event empty state when an active lead exists on another event', async () => {
    const board = builder({
      data: [
        {
          id: 'another-lead',
          event_id: 'another-event',
          registered_at: '2026-12-08T12:00:00Z',
          first_viewed_at: '2026-12-08T12:30:00Z',
          problems: [],
          bookings: [],
          prospect_requests: [],
        },
      ],
      error: null,
    });
    const sessionQueries = [board, builder(empty)];
    from.mockImplementation((table) =>
      table === 'sessions' ? sessionQueries.shift() : builder(empty),
    );
    const event = 'd0593ee1-abce-40b2-98df-5a789d1dc5d8';
    const html = renderToStaticMarkup(
      await DashboardPage({
        searchParams: Promise.resolve({ event: 'all' }),
        params: Promise.resolve({}),
      }),
    );
    expect(html).toMatch(/Next up.*Add what you talked about.*Add notes/);
    expect(html).not.toContain('Three steps to your first lead');
    expect(from).not.toHaveBeenCalledWith('business_profiles');
    expect(board.eq).not.toHaveBeenCalledWith('event_id', event);
    expect(board.eq).toHaveBeenCalledWith('status', 'active');
    expect(board.is).toHaveBeenCalledWith('erasure_requested_at', null);
  });

  it.each([
    ['invalid', true],
    ['https://cal.com/rep/intro', false],
  ] as const)(
    'takes the booking warning from the board profile when its booking URL is %s',
    async (booking_url, warning) => {
      // Shared details count as leads even when there are no physical or QR sessions.
      listCardLeads.mockResolvedValue([{ id: 'shared-lead' }]);
      from.mockImplementation((table) =>
        table === 'profiles' ? builder({ data: { booking_url }, error: null }) : builder(empty),
      );
      const html = renderToStaticMarkup(await renderDashboard());
      expect(html).not.toContain('Three steps to your first lead');
      expect(html.includes('Add a booking link')).toBe(warning);
      if (warning)
        expect(html).toMatch(/aria-label="Setup\. Add a booking link[^"]*" href="\/settings"/);
      expect(from).not.toHaveBeenCalledWith('business_profiles');
      expect(from).not.toHaveBeenCalledWith('playbook_entries');
      expect(from.mock.calls.filter(([table]) => table === 'sessions')).toHaveLength(1);
    },
  );

  it.each(['sessions', 'profiles', 'business_profiles', 'playbook_entries'])(
    'lets the dashboard error boundary handle a failed core %s read',
    async (table) => {
      from.mockImplementation((name) => builder(name === table ? failed : empty));
      await expect(renderDashboard()).rejects.toThrow('database unavailable');
    },
  );

  it('degrades the dashboard, with a logged notice, when the shared-details panel fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    listCardLeads.mockRejectedValue(new Error('database unavailable'));
    const tree = await renderDashboard();
    const found = collect(tree);
    expect(found).toContain('panel:Shared details');
    expect(found).not.toContain('All caught up.');
    expect(from).not.toHaveBeenCalledWith('business_profiles');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('dashboard_panel_failed'));
    log.mockRestore();
  });

  it.each(['card_batches', 'cards'])(
    'lets the cards error boundary handle a failed %s read',
    async (table) => {
      from.mockImplementation((name) => builder(name === table ? failed : empty));
      await expect(CardsPage()).rejects.toThrow('database unavailable');
    },
  );

  it.each([
    { profile: { full_name: 'Sam' }, cards: [{ id: 'card' }], visible: true },
    { profile: { full_name: 'Sam' }, cards: [], visible: false },
    { profile: null, cards: [{ id: 'card' }], visible: false },
  ])('sets the Card preview live status visibility to $visible ($#)', async (input) => {
    const live = builder({ data: input.cards, error: null });
    from.mockImplementation((table) =>
      table === 'cards'
        ? live
        : builder(table === 'profiles' ? { data: input.profile, error: null } : empty),
    );

    const html = renderToStaticMarkup(await PublicCardPage());
    expect(html.includes('data-status="Live"')).toBe(input.visible);
    if (input.visible) expect(html).toContain('>Card live<');
    expect(live.select).toHaveBeenCalledExactlyOnceWith('id');
    expect(live.eq).toHaveBeenCalledWith('user_id', 'rep');
    expect(live.not).toHaveBeenCalledWith('verified_at', 'is', null);
    expect(live.is).toHaveBeenCalledWith('screen_issued_at', null);
    expect(live.in).toHaveBeenCalledWith('status', ['available', 'assigned']);
    expect(live.eq).toHaveBeenCalledWith('prospect_details_removed', false);
    expect(live.limit).toHaveBeenCalledWith(1);
  });

  it('shows Events, NFC cards and the existing warning links in Setup', async () => {
    from.mockImplementation(() => builder(empty));

    const html = renderToStaticMarkup(await SettingsPage());
    expect(html).toMatch(/href="\/events"[^>]*><span[^>]*>Events/);
    expect(html).toMatch(/href="\/cards"[^>]*><span[^>]*>NFC cards/);
    expect(html).toMatch(
      /href="\/settings\/card#booking_url"[^>]*><span>My profile.*Add a booking link/,
    );
    expect(html).toMatch(
      /href="\/settings\/privacy"[^>]*><span>Account and privacy.*Email alerts off/,
    );
  });

  it('propagates a failed Card preview live-card read', async () => {
    from.mockImplementation((table) => builder(table === 'cards' ? failed : empty));
    await expect(PublicCardPage()).rejects.toMatchObject({
      name: 'DbReadError',
      label: 'rep live card read',
      message: 'rep live card read failed: database unavailable',
    });
  });

  it('reads physical cards past the page boundary and excludes erased leads on every page', async () => {
    const fullPage = Array.from({ length: 1000 }, (_, index) => ({
      code: `CARD${String(index).padStart(4, '0')}`,
      status: 'available',
      verified_at: null,
      sessions: [],
    }));
    const head = builder({ data: fullPage, error: null });
    // The embedded filter omits the lead but keeps its assigned card.
    const tail = builder({
      data: [{ code: 'TAILCARD', status: 'assigned', verified_at: 'verified', sessions: [] }],
      error: null,
    });
    const pages = [head, tail];
    from.mockImplementation((table) => (table === 'cards' ? pages.shift() : builder(empty)));

    const html = renderToStaticMarkup(await CardsPage());
    expect(html).toContain('CARD-0000');
    expect(html).toContain('TAIL-CARD');
    expect(html).toContain('Lead unavailable');
    expect(head.range).toHaveBeenCalledWith(0, 999);
    expect(tail.range).toHaveBeenCalledWith(1000, 1999);
    for (const page of [head, tail]) {
      expect(page.eq).toHaveBeenCalledWith('user_id', 'rep');
      expect(page.is).toHaveBeenCalledWith('screen_issued_at', null);
      expect(page.is).toHaveBeenCalledWith('sessions.erasure_requested_at', null);
      expect(page.eq).toHaveBeenCalledWith('sessions.user_id', 'rep');
      expect(page.eq).toHaveBeenCalledWith('sessions.status', 'active');
      expect(page.order).toHaveBeenCalledWith('registered_at', {
        referencedTable: 'sessions',
        ascending: false,
      });
    }
  });
});

describe('staff tap verification', () => {
  it.each([
    ['verification update', [failed]],
    ['read after no update', [empty, failed]],
    ['written update', [{ data: [{ code: 'ABCDEFGH' }], error: null }, failed]],
  ] as const)('throws on a failed %s', async (_stage, results) => {
    for (const result of results) from.mockReturnValueOnce(builder(result));
    await expect(verifyCardTap('ABCDEFGH', 'staff@example.test')).rejects.toThrow(
      'database unavailable',
    );
  });
});

it('renders seven decorative portfolio segments with only the two kept segments highlighted', () => {
  const html = renderToStaticMarkup(createElement(PortfolioRing, { kept: 2, total: 7 }));
  expect(html).toContain(`class="${styles.portfolioRing}" aria-hidden="true"`);
  expect(html.match(/<circle\b/g)).toHaveLength(7);
  expect(html.split(`class="${styles.ringDone}"`)).toHaveLength(3);
  expect(html).toContain('>2/7</span>');
});

it('excludes opened, unsaved card-free leads from People, Today and event reads', async () => {
  const query = builder(empty);
  query.or = vi.fn(() => query);
  from.mockReturnValue(query);
  await listSessions('rep', { board: true });
  await listEventCountSessions('rep');
  await listEventDetailSessions('rep', 'event');
  expect(query.or).toHaveBeenCalledTimes(3);
  expect(query.or).toHaveBeenCalledWith(
    'card_id.not.is.null,details_revision.gt.0,details_completed_at.not.is.null',
  );
});
