import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { DetailsForm } from '@/app/(app)/sessions/[id]/edit/details-form';
import { LeadSummary } from '@/app/(app)/sessions/[id]/edit/lead-summary';
import { LeadTabs } from '@/app/(app)/sessions/[id]/lead-tabs';
import { followupPath } from '@/lib/domain/reach-by';
import { resolveTab, tabHref } from '@/lib/domain/lead-tabs';
import { nextHandoff, sentPromptBack } from '@/lib/domain/sent-prompt';
import { cardServesPage, pageAvailability } from '@/lib/domain/render-state';
import { ReachBy } from '@/app/(app)/sessions/[id]/edit/reach-by';
import { DEFAULT_FOLLOWUP_PREFS } from '@/lib/domain/followup-prefs';
import { reachOptions } from '@/lib/domain/reach-by';
import { sentMovesToWaiting } from '@/lib/rep/board';
import {
  filledSteps,
  leadProgress,
  stepCaption,
  type ProgressInput,
} from '@/lib/rep/lead-progress';
import type { Row } from '@/lib/db/types';

describe('lead tabs', () => {
  it('opens Follow up when there is something to follow up, else Details', () => {
    expect(resolveTab(null, true)).toBe('follow');
    expect(resolveTab(undefined, false)).toBe('details');
  });
  it('lets ?tab= win, and ignores a value that is not a tab', () => {
    expect(resolveTab('details', true)).toBe('details');
    expect(resolveTab('follow', false)).toBe('follow');
    expect(resolveTab('page', true)).toBe('follow');
    expect(resolveTab('nonsense', false)).toBe('details');
  });
  it('gives every tab a real address', () => {
    expect(tabHref('s1', 'follow')).toBe('/sessions/s1/edit?tab=follow');
    expect(tabHref('s1', 'details')).toBe('/sessions/s1/edit?tab=details');
    expect(tabHref('s1', 'page')).toBe('/sessions/s1/preview');
  });
  it('marks the current tab and links all three', () => {
    const html = renderToStaticMarkup(<LeadTabs id="s1" current="details" />);
    const links = [...html.matchAll(/<a [^>]*>[^<]*<\/a>/g)].map((m) => m[0]);
    expect(links).toHaveLength(3);
    expect(links[0]).toContain('href="/sessions/s1/edit?tab=follow"');
    expect(links[0]).toContain('Follow up');
    expect(links[1]).toContain('aria-current="page"');
    expect(links[1]).toContain('Details');
    expect(links[2]).toContain('href="/sessions/s1/preview"');
    expect(links[2]).not.toContain('aria-current');
  });
});

const base: ProgressInput = {
  registered_at: '2026-12-08T14:36:00Z',
  card_id: 'c1',
  card_ok: true,
  availability: 'ready',
  enrichment_status: 'queued',
  enrichment_completed_at: null,
  rep_pitch: null,
  rep_pitch_edited_at: null,
  pitch_approved_at: null,
  first_viewed_at: null,
  pitch_approved_revision: null,
  details_revision: 1,
  booking: null,
};

describe('lead progress', () => {
  it('has only Met before the page is ready', () => {
    const steps = leadProgress(base);
    expect(steps.map((s) => s.reached)).toEqual([true, false, false, false]);
    expect(filledSteps(steps)).toBe(1);
  });
  it('takes each time from its own column', () => {
    const steps = leadProgress({
      ...base,
      enrichment_status: 'completed',
      enrichment_completed_at: '2026-12-08T14:38:00Z',
      first_viewed_at: '2026-12-08T15:02:00Z',
      booking: { created_at: '2026-12-08T16:00:00Z' },
    });
    expect(steps.map((s) => s.at)).toEqual([
      '2026-12-08T14:36:00Z',
      '2026-12-08T14:38:00Z',
      '2026-12-08T15:02:00Z',
      '2026-12-08T16:00:00Z',
    ]);
    expect(filledSteps(steps)).toBe(4);
  });
  it('is not live while the rep still has to approve it, or with no card', () => {
    const done = { ...base, enrichment_status: 'completed' };
    expect(leadProgress({ ...done, availability: 'held' })[1]!.reached).toBe(false);
    expect(leadProgress({ ...done, availability: 'no_details' })[1]!.reached).toBe(false);
    expect(leadProgress({ ...done, card_ok: false })[1]!.reached).toBe(false);
    expect(leadProgress({ ...done, card_id: null })[1]!.reached).toBe(false);
  });
  it('uses the approval time when the rep reviews, the rep edit time for their own words', () => {
    const done = {
      ...base,
      enrichment_status: 'completed',
      enrichment_completed_at: '2026-12-08T14:38:00Z',
    };
    const approved = { ...done, pitch_approved_at: '2026-12-08T14:50:00Z', details_revision: 2 };
    expect(leadProgress({ ...approved, pitch_approved_revision: 2 })[1]!.at).toBe(
      '2026-12-08T14:50:00Z',
    );
    // An approval of an earlier run is not when this page went live.
    expect(leadProgress({ ...approved, pitch_approved_revision: 1 })[1]!.at).toBe(
      '2026-12-08T14:38:00Z',
    );
    expect(
      leadProgress({ ...done, rep_pitch: 'Mine', rep_pitch_edited_at: '2026-12-08T14:40:00Z' })[1]!
        .at,
    ).toBe('2026-12-08T14:40:00Z');
  });
  it('shows a reached step with no stored time as reached, never a made-up time', () => {
    const steps = leadProgress({
      ...base,
      enrichment_status: 'completed',
      booking: { created_at: null },
    });
    expect(steps[1]).toMatchObject({ reached: true, at: null });
    expect(steps[3]).toMatchObject({ reached: true, at: null });
    const now = new Date('2026-12-08T18:00:00Z');
    expect(stepCaption(steps[1]!, now, 'UTC')).toBe('✓');
    expect(stepCaption(steps[2]!, now, 'UTC')).toBe('–');
  });
  it('fills up to the latest step reached, even over a gap', () => {
    const steps = leadProgress({ ...base, first_viewed_at: '2026-12-08T15:02:00Z' });
    expect(steps.map((s) => s.reached)).toEqual([true, false, true, false]);
    expect(filledSteps(steps)).toBe(3);
  });
  it('writes times in the rep zone: the clock today, the day another day; Met is the day only', () => {
    const now = new Date('2026-12-08T18:00:00Z');
    const at = (iso: string, zone = 'UTC', key: 'met' | 'live' = 'live') =>
      stepCaption({ key, label: '', reached: true, at: iso }, now, zone);
    expect(at('2026-12-08T14:36:00Z')).toBe('14:36');
    expect(at('2026-12-07T14:36:00Z')).toBe('7 Dec');
    expect(at('2026-12-08T14:36:00Z', 'Asia/Dubai')).toBe('18:36');
    expect(at('2026-12-08T14:36:00Z', 'UTC', 'met')).toBe('8 Dec');
    // The same day and month a year earlier is not today.
    expect(at('2025-12-08T14:36:00Z')).toBe('8 Dec');
    // Local midnight in Dubai: 20:30Z on the 7th is 00:30 on the 8th there, so today; 19:30Z is not.
    expect(at('2026-12-07T20:30:00Z', 'Asia/Dubai')).toBe('00:30');
    expect(at('2026-12-07T19:30:00Z', 'Asia/Dubai')).toBe('7 Dec');
  });
  it('renders the bar with captions and dir=auto on names', () => {
    const html = renderToStaticMarkup(
      <LeadSummary
        company="شركة"
        eventName="Fleet Summit"
        ask={{ channel: 'call', at: '2026-12-08T16:40:00Z', when: '16:40' }}
        steps={leadProgress(base)}
        now={new Date('2026-12-08T18:00:00Z')}
        timeZone="UTC"
      />,
    );
    expect(html).toContain('dir="auto"');
    expect(html).toContain('Asked to call');
    expect(html).toContain('16:40');
    expect(html).toMatch(/Met.*8 Dec.*Live.*–/);
  });
});

describe('Did you send it? prompt', () => {
  const run = (...events: Parameters<typeof nextHandoff>[1][]) => {
    let phase: Parameters<typeof nextHandoff>[0] = 'idle';
    const asks: boolean[] = [];
    for (const event of events) {
      const next = nextHandoff(phase, event);
      phase = next.phase;
      asks.push(next.ask);
    }
    return asks;
  };
  it('asks when the rep returns after a hand-off, and only once', () => {
    expect(run('handoff', 'hidden', 'visible', 'hidden', 'visible')).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
  });
  it('never asks without a hand-off, or when the page never went away', () => {
    expect(run('hidden', 'visible')).toEqual([false, false]);
    expect(run('handoff', 'visible')).toEqual([false, false]);
  });
  it('lets an unconfirmed launch expire, so a later app switch never asks', () => {
    expect(run('handoff', 'expire', 'hidden', 'visible')).toEqual([false, false, false, false]);
    // Once the page has gone away the window no longer matters.
    expect(run('handoff', 'hidden', 'expire', 'visible')).toEqual([false, false, false, true]);
  });
  it('stops waiting when the lead, ask or channel changes', () => {
    expect(run('handoff', 'hidden', 'reset', 'visible')).toEqual([false, false, false, false]);
  });
  it('names where they came back from and what Sent does', () => {
    expect(sentPromptBack('call')).toBe('You just came back from your call.');
    expect(sentPromptBack('whatsapp')).toBe('You just came back from WhatsApp.');
  });
  it('Sent uses the dock path: completes the open request, else the generic send', () => {
    expect(followupPath('s1', 'sent', 'r1')).toBe('/api/sessions/s1/requests/r1/done');
    expect(followupPath('s1', 'sent', null)).toBe('/api/sessions/s1/followup/sent');
  });
});

describe('the lead screen', () => {
  const session = {
    id: 'lead-1',
    details_completed_at: '2026-12-10T09:00:00Z',
    card_id: 'card',
    problems: [],
    registered_at: '2026-12-10T09:00:00Z',
    event_sequence_number: 1,
    memorable_info: 'MD signs off after the fleet review',
  } as Partial<Row<'sessions'>> as Row<'sessions'>;
  const render = (initialTab: 'follow' | 'details') =>
    renderToStaticMarkup(
      <DetailsForm
        session={session}
        niches={[]}
        fallbackProblems={[]}
        eventName={null}
        cardCode=""
        events={[]}
        lookupEnabled={false}
        scanEnabled={false}
        aiEnabled={false}
        justRegistered={false}
        initialTab={initialTab}
        hasFollowUp
        reach={<div id="dock-marker">DOCK</div>}
        lead={<p>LEAD-SUMMARY</p>}
      />,
    );
  it('renders one lead with the save bar hidden until editing', () => {
    const html = render('follow');
    expect(html).toMatch(/LEAD-SUMMARY.*DOCK.*Edit details.*hidden="" class="_capture_.*>Save</s);
    expect(html).not.toContain('aria-label="Lead"');
  });
  it('shows the private note on Follow up for the rep, read from the rep-only session', () => {
    expect(render('follow')).toContain('Only you see this');
    expect(render('follow')).toContain('MD signs off after the fleet review');
  });
});

describe('the private note and the prospect page', () => {
  it('is not in what the prospect page loads', () => {
    const source = readFileSync('lib/db/landing.ts', 'utf8');
    const columns = source.slice(
      source.indexOf('const PROSPECT_SESSION_COLUMNS'),
      source.indexOf('export type ProspectSession'),
    );
    expect(columns).toContain("'prospect_name'");
    expect(columns).not.toContain('memorable_info');
  });
  it('is not used by anything under the prospect route', () => {
    const view = readFileSync('app/c/[code]/prospect-view.tsx', 'utf8');
    expect(view).not.toMatch(/memorable_info|memorableInfo|\.memorable\b/);
  });
});

describe('the sheet markup', () => {
  const html = renderToStaticMarkup(
    <ReachBy
      sessionId="s1"
      first="مريم"
      initial="whatsapp"
      request={null}
      options={reachOptions(DEFAULT_FOLLOWUP_PREFS, null, 'مريم')}
      targets={{
        linkedin: { href: null, text: null },
        whatsapp: { href: 'https://wa.me/1?text=Hi', text: 'Hi' },
        email: { href: null, text: null },
        call: { href: null, text: null },
        text: { href: null, text: null },
      }}
      shareText=""
      metInPerson={false}
      movesToWaiting
    />,
  );
  it('isolates the name in English copy and has sentence-case Not yet / Sent', () => {
    expect(html).toContain('<bdi dir="auto">مريم</bdi>');
    expect(html).toContain('Sent moves');
    expect(html).toContain('Not yet');
    expect(html).toContain('>Sent</button>');
    expect(html).not.toContain('Undo');
  });
});

describe('page availability (shared with the landing page)', () => {
  const s = {
    details_completed_at: '2026-12-08T10:00:00Z',
    problems: ['Fleet downtime'],
    custom_problems: null,
    rep_pitch: null,
    enrichment_status: 'completed',
    details_revision: 1,
    pitch_approved_revision: null,
  };
  it('needs saved details and a conversation, then follows the review rule', () => {
    expect(pageAvailability({ ...s, details_completed_at: null }, false)).toBe('no_details');
    expect(pageAvailability({ ...s, problems: [] }, false)).toBe('no_details');
    expect(pageAvailability(s, false)).toBe('ready');
    expect(pageAvailability(s, true)).toBe('held');
    expect(pageAvailability({ ...s, pitch_approved_revision: 1 }, true)).toBe('ready');
  });
});

describe('the sheet footnote', () => {
  const sheet = (movesToWaiting: boolean) =>
    renderToStaticMarkup(
      <ReachBy
        sessionId="s1"
        first="Tom"
        initial="whatsapp"
        request={null}
        options={reachOptions(DEFAULT_FOLLOWUP_PREFS, null, 'Tom')}
        targets={{
          linkedin: { href: null, text: null },
          whatsapp: { href: 'https://wa.me/1?text=Hi', text: 'Hi' },
          email: { href: null, text: null },
          call: { href: null, text: null },
          text: { href: null, text: null },
        }}
        shareText=""
        metInPerson={false}
        movesToWaiting={movesToWaiting}
      />,
    );
  it('promises Waiting only when the lead would land there', () => {
    expect(sheet(true)).toContain('to Waiting on');
    expect(sheet(false)).not.toContain('Waiting on');
  });
  const lead = {
    viewed: true,
    booked: false,
    complete: true,
    enrichment: 'completed',
    held: false,
    edited: false,
    approved: true,
  };
  it('uses the board grouping: a card-free or incomplete lead stays where it is', () => {
    expect(sentMovesToWaiting(lead)).toBe(true);
    expect(sentMovesToWaiting(lead, { cardFree: true })).toBe(false);
    expect(sentMovesToWaiting({ ...lead, complete: false })).toBe(false);
  });
});

describe('card eligibility for Live', () => {
  const card = {
    status: 'active',
    written_at: null,
    verified_at: null,
    screen_issued_at: null,
    prospect_details_removed: false,
  };
  it('refuses removed details and an unverified written sticker', () => {
    expect(cardServesPage(card)).toBe(true);
    expect(cardServesPage({ ...card, prospect_details_removed: true })).toBe(false);
    expect(
      cardServesPage({ ...card, status: 'available', written_at: '2026-12-01T00:00:00Z' }),
    ).toBe(false);
    expect(
      cardServesPage({
        ...card,
        status: 'available',
        written_at: '2026-12-01T00:00:00Z',
        verified_at: '2026-12-02T00:00:00Z',
      }),
    ).toBe(true);
  });
});

it('opens the Topics step when editing a saved lead without topics', () => {
  const html = renderToStaticMarkup(
    <DetailsForm
      session={
        {
          id: 'lead-2',
          status: 'active',
          prospect_name: 'Sam Example',
          details_completed_at: '2026-12-10T09:00:00Z',
          registered_at: '2026-12-10T09:00:00Z',
          problems: [],
          custom_problems: null,
        } as Partial<Row<'sessions'>> as Row<'sessions'>
      }
      niches={[]}
      fallbackProblems={['Hiring']}
      eventName={null}
      cardCode=""
      events={[]}
      lookupEnabled={false}
      scanEnabled={false}
      aiEnabled={false}
      justRegistered={false}
      initialTab="details"
    />,
  );
  expect(html).toMatch(/aria-current="step"[^>]*>Topics<\/button>/);
  expect(html).toMatch(/ Hiring<\/button>/);
});

it('puts manual follow-up under More when Autopilot owns the Follow up card', () => {
  const form = readFileSync('app/(app)/sessions/[id]/edit/details-form.tsx', 'utf8');
  expect(form).toMatch(/<summary>More<\/summary>[\s\S]{0,200}manualFollowUp/);
});

it('keeps one back arrow in People lead navigation', () => {
  const source = readFileSync('app/(app)/sessions/[id]/edit/neighbours.tsx', 'utf8');
  expect(source.match(/<ChevronLeft /g)).toHaveLength(1);
});
