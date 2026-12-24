import { renderToStaticMarkup } from 'react-dom/server';
import { it, expect, vi } from 'vitest';
import { ActivityPanel, PageActivity } from '@/app/(app)/sessions/[id]/edit/page-activity';
import { POST } from '@/app/api/landing/[code]/feedback/[signal]/route';
import { boardPhotos } from '@/lib/enrich/person/board-photos';
import { feedbackSignals } from '@/lib/landing/signals';

const m = vi.hoisted(() => ({
  record: vi.fn(() => new Response()),
  read: vi.fn(),
  enabled: true,
  activity: false,
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/security/origin', () => ({
  sameOrigin: (r: Request) => r.headers.get('origin') === 'https://example.org',
}));
vi.mock('@/lib/landing/record-event', () => ({ recordLandingEvent: m.record }));
vi.mock('@/lib/api', () => ({
  fail: (_: string, status: number) => new Response(null, { status }),
}));
vi.mock('@/lib/enrich/person/flag', () => ({ personEnrichOn: () => m.enabled }));
vi.mock('@/lib/db/service', () => ({
  serviceClient: () => ({
    from: () => {
      if (m.activity) {
        const events = ['example_opened', 'booking_opened', 'linkedin_opened', 'page_useful'];
        let head = false;
        const q = {
          eq: () => q,
          is: () => q,
          order: () => q,
          select: (_: string, opts?: { head?: boolean }) => {
            head = Boolean(opts?.head);
            return q;
          },
          in: (_: string, types: string[]) =>
            head ? { count: events.filter((e) => types.includes(e)).length } : q,
          limit: () => ({
            data: events.map((type) => ({ type, occurred_at: '2026-12-18T12:00:00Z' })),
          }),
        };
        return q;
      }
      const q = { eq: () => q, is: () => q, select: () => q, in: () => q, abortSignal: m.read };
      return q;
    },
  }),
}));
function post(signal: string, origin = 'https://example.org') {
  return POST(new Request('https://example.org', { method: 'POST', headers: { origin } }), {
    params: Promise.resolve({ code: 'TEST', signal }),
  });
}
it('only accepts fixed same-origin feedback signals', async () => {
  expect((await post('toString')).status).toBe(400);
  expect((await post('unclear', 'https://other.example')).status).toBe(403);
  expect(m.record).not.toHaveBeenCalled();
  for (const [slug, type] of feedbackSignals) {
    await post(slug);
    expect(m.record).toHaveBeenLastCalledWith('TEST', type);
  }
});
it('shows booking friction without suggesting a confirmed booking or exposing unknown event types', () => {
  const html = renderToStaticMarkup(
    <ActivityPanel
      count={2}
      last={null}
      timezone="UTC"
      events={['page_booking_help', 'booking_opened', 'unknown_event'].map((type) => ({
        type,
        occurred_at: '2026-12-18T12:00:00Z',
      }))}
    />,
  );
  expect(html).toContain('Trouble booking');
  expect(html).toContain('Opened booking link');
  expect(html).not.toContain('unknown_event');
});
it('uses only matching current profile pictures and fails closed on errors or disabled lookup', async () => {
  const url = 'https://www.linkedin.com/in/sam-rivers';
  const lead = { id: '1', linkedin_url: url, prospect_name: 'Sam Rivers' };
  const row = {
    sessions: lead,
    session_id: '1',
    url,
    profile_name: 'Sam Rivers',
    photo: 'https://media.licdn.com/photo',
  };
  for (const change of [
    {},
    { profile_name: 'George West' },
    { sessions: { ...lead, linkedin_url: null } },
    { photo: 'https://example.com/x' },
  ]) {
    m.read.mockResolvedValueOnce({ data: [{ ...row, ...change }] });
    expect((await boardPhotos('rep', [lead])).get('1')).toBe(
      Object.keys(change).length ? undefined : row.photo,
    );
  }
  m.read.mockRejectedValueOnce(new Error('offline'));
  expect((await boardPhotos('rep', [lead])).size).toBe(0);
  m.enabled = false;
  expect((await boardPhotos('rep', [lead])).size).toBe(0);
  expect(m.read).toHaveBeenCalledTimes(5);
});

it('keeps failed lookups visible and suppresses removed, queued and disabled photos', async () => {
  m.enabled = true;
  const url = 'https://www.linkedin.com/in/sam-rivers';
  const lead = { id: '1', linkedin_url: url, prospect_name: 'Sam Rivers' };
  for (const [status, expected] of [
    ['error', 'Retry lookup'],
    ['skipped', 'Retry lookup'],
    ['not_matched', 'Check match'],
    ['removed', undefined],
    ['queued', undefined],
    ['none', 'Not looked up'],
  ]) {
    const issues = new Map<string, string>();
    m.read.mockResolvedValueOnce({
      data:
        status === 'none'
          ? []
          : [
              {
                status,
                sessions: lead,
                session_id: '1',
                url,
                profile_name: 'Sam Rivers',
                photo: 'https://media.licdn.com/photo',
                removed_urls: status === 'removed' ? [url] : [],
              },
            ],
    });
    expect((await boardPhotos('rep', [lead], issues)).size).toBe(0);
    expect(issues.get('1')).toBe(expected);
  }
});

it('shows failed copies in lead activity', () => {
  expect(
    renderToStaticMarkup(
      <ActivityPanel
        count={1}
        last={null}
        timezone="UTC"
        events={[{ type: 'page_email_failed', occurred_at: '2026-12-24' }]}
      />,
    ),
  ).toContain('Copy not sent. Please email the visitor.');
});

it('counts example, booking and LinkedIn clicks as taps and shows them in activity', async () => {
  m.activity = true;
  try {
    const html = renderToStaticMarkup(
      await PageActivity({
        session: {
          id: 'lead',
          user_id: 'rep',
          status: 'active',
          view_count: 2,
        } as Parameters<typeof PageActivity>[0]['session'],
        userId: 'rep',
        timezone: 'UTC',
        hasLeadPage: true,
      }),
    );
    expect(html).toContain('<b>3</b> taps');
    expect(html).toContain('Opened example');
    expect(html).toContain('Opened booking link');
    expect(html).toContain('Opened LinkedIn link');
    expect(html).toMatch(/<summary[^>]*>.*lucide-chevron-right.*Page activity/);
  } finally {
    m.activity = false;
  }
});
