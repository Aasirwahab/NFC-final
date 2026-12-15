import { describe, expect, it } from 'vitest';
import { eventCounts, eventPhase, formatEventDate } from '@/lib/rep/events';
import { portfolioSections } from '@/lib/rep/portfolio';

describe('Portfolio completeness', () => {
  it('leaves missing content, blank text, and the default tone empty', () => {
    const sections = portfolioSections({
      profile: { bio: ' ', pitch_tone: 'warm', pitch_hook: null, pitch_avoid: '' },
      business: null,
      knowledge: [{ topic: 'proof', content: '  ' }],
      showcase: { items: [], quote: null },
      playbook: [],
    });
    expect(sections).toHaveLength(7);
    expect(sections.filter(({ kept }) => kept)).toEqual([]);
  });

  it('maps existing profile, imported knowledge, showcase, and playbook content once per section', () => {
    const sections = portfolioSections({
      profile: { bio: 'A rep', pitch_tone: 'direct', pitch_hook: 'Offer', pitch_avoid: 'cheap' },
      business: { company_name: 'Company', tagline: 'Tagline', services: ['Service'] },
      knowledge: [
        { topic: 'pricing', content: 'Vary by project' },
        { topic: 'case studies', content: 'A documented project' },
      ],
      showcase: { items: [], quote: { quote: 'Real customer quote' } },
      playbook: [{ problem: 'Downtime' }],
    });
    expect(sections.filter(({ kept }) => kept)).toHaveLength(7);
  });

  it('does not count proof as a case study or a company name as an offer', () => {
    const sections = portfolioSections({
      profile: null,
      business: { company_name: 'Company', tagline: null, services: [' '] },
      knowledge: [{ topic: 'proof', content: 'A verified statistic' }],
      showcase: { items: [], quote: null },
      playbook: [],
    });
    expect(sections.filter(({ kept }) => kept).map(({ id }) => id)).toEqual(['who', 'proof']);
  });
});

describe('event phase', () => {
  it.each([
    ['2026-12-07', 'Before'],
    ['2026-12-08', 'Live'],
    ['2026-12-09', 'Follow-up'],
  ] as const)('maps the single event day against %s', (today, phase) => {
    expect(eventPhase('2026-12-08', today)).toBe(phase);
  });

  it('leaves undated events without a phase and displays dates without a time-zone shift', () => {
    expect(eventPhase(null, '2026-12-08')).toBeNull();
    expect(formatEventDate(null)).toBe('No date set');
    expect(formatEventDate('2026-12-08')).toBe('8 Dec 2026');
  });

  it('displays a fallback for an invalid event date', () => {
    expect(formatEventDate('invalid-date')).toBe('No date set');
  });
});

describe('event counts', () => {
  it('counts held, edited, failed and approved notes according to the review setting', () => {
    const completed = {
      first_viewed_at: null,
      problems: ['Delivery'],
      custom_problems: null,
      enrichment_status: 'completed',
      details_revision: 2,
      pitch_approved_revision: null,
      has_rep_pitch: false,
      bookings: [],
    } satisfies Parameters<typeof eventCounts>[0][number];
    const sessions: Parameters<typeof eventCounts>[0] = [
      { ...completed, problems: [], enrichment_status: 'pending' },
      completed,
      { ...completed, has_rep_pitch: true, enrichment_status: 'failed' },
      { ...completed, enrichment_status: 'failed' },
      { ...completed, enrichment_status: 'failed', bookings: [{ status: 'confirmed' }] },
      { ...completed, enrichment_status: 'failed', pitch_approved_revision: 2 },
      {
        ...completed,
        pitch_approved_revision: 2,
        first_viewed_at: '2026-12-08T12:01:00Z',
        bookings: [{ status: 'confirmed' }],
      },
      { ...completed, enrichment_status: 'processing' },
    ];
    expect(eventCounts(sessions, true)).toEqual({
      met: 8,
      live: 3,
      viewed: 1,
      booked: 2,
      attention: { review: 2, missing: 1, safe: 0, booked: 1 },
    });
    expect(eventCounts(sessions, false)).toEqual({
      met: 8,
      live: 6,
      viewed: 1,
      booked: 2,
      attention: { review: 0, missing: 1, safe: 1, booked: 1 },
    });
    expect(eventCounts([], true)).toEqual({
      met: 0,
      live: 0,
      viewed: 0,
      booked: 0,
      attention: { review: 0, missing: 0, safe: 0, booked: 0 },
    });
  });
});
