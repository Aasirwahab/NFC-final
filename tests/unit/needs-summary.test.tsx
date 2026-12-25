import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { NeedsSummary } from '@/app/(app)/sessions/[id]/edit/needs-summary';
import { buildNeedsSummary, needsSummaryEdit } from '@/lib/rep/needs-summary';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const empty: Parameters<typeof buildNeedsSummary>[0] = {
  research: null,
  revision: 4,
  legacyPlanCurrent: false,
  edits: null,
  privateNote: null,
  topics: [],
  picked: null,
  form: null,
  questions: [],
  cardNotes: [],
  taps: [],
  openRequest: null,
  booked: false,
  hasContact: false,
};

const plan = {
  their_real_problem: 'Scheduling',
  why_now: null,
  constraints: ['Keep the current calendar'],
  best_service: 'Scheduling guidance',
  angle: 'Start with a checklist',
  usable_context: [],
  never_mention: [],
  intent: 'unknown',
  next_step: 'Ask about the handoff.',
};

const summary = (overrides: Partial<typeof empty> = {}) =>
  buildNeedsSummary({ ...empty, ...overrides });

describe('needs summary', () => {
  it('keeps rep topics and prospect answers distinct', () => {
    const topics = ['Scheduling', 'Their pick'];
    expect(summary({ topics: ['Scheduling'] }).lines[0]).toMatchObject({
      label: 'You talked about',
      text: 'Scheduling',
      source: 'From your topics',
    });
    expect(summary({ topics, picked: ['Their pick'] }).lines[0]).toMatchObject({
      label: 'Asked for',
      text: 'Their pick',
      source: 'They tapped this',
    });
    expect(
      summary({ topics, questions: ['Thanks!', 'Can you send a checklist?'] }).lines[0],
    ).toMatchObject({
      label: 'Asked for',
      text: 'Can you send a checklist?',
      source: 'They typed this',
    });
    expect(summary({ topics, cardNotes: ['Please send availability.'] }).lines[0]?.text).toBe(
      'Please send availability.',
    );
    expect(
      summary({
        topics,
        form: [
          { label: 'Name', value: 'Jamie Example' },
          { label: 'Best time?', value: 'Morning' },
        ],
      }).lines[0],
    ).toMatchObject({ text: 'Morning', source: 'They shared this' });
    expect(
      summary({ topics, form: [{ label: 'Name', value: 'Jamie Example' }] }).lines[0]?.text,
    ).toBe('Scheduling · Their pick');
  });

  it('gives an empty lead a topics link and never treats a visit as evidence', () => {
    const result = summary({ taps: ['page_returned', 'page_visible_30'] });
    expect(result.lines).toEqual([]);
    const markup = renderToStaticMarkup(
      <NeedsSummary summary={result} sessionId="test" revision={4} onTopics={() => {}} />,
    );
    expect(markup).toContain('href="#quick-note"');
    expect(markup).toContain('Add what you talked about');
  });

  it.each([
    [{ openRequest: 'call' }, 'Reply to their request.'],
    [{ booked: true }, 'Ask what to cover in the meeting.'],
    [{ taps: ['booking_opened'] }, 'Ask if they found a time.'],
    [{ topics: ['Scheduling'] }, 'Ask how to reach them.'],
    [{ hasContact: true, questions: ['When can we start?'] }, 'Ask what they’d like to discuss.'],
  ] satisfies [Partial<typeof empty>, string][])(
    'uses the saved state when no plan exists (%j)',
    (facts, next) => {
      expect(summary(facts).lines.map(({ id, text }) => [id, text])).toContainEqual(['next', next]);
      expect(summary(facts).lines.some(({ id }) => id === 'worry')).toBe(false);
    },
  );

  it('prefers the first usable base constraint and rejects stale or unproven plans', () => {
    const research = {
      plan: { ...plan, constraints: ['', ...plan.constraints] },
      plan_details_revision: 4,
    };
    expect(summary({ research }).lines).toMatchObject([
      { id: 'worry', text: 'Keep the current calendar', guess: true },
      { id: 'next', text: plan.next_step },
    ]);
    expect(summary({ research, revision: 5, legacyPlanCurrent: true }).lines).toEqual([]);
    expect(summary({ research: { plan } }).lines).toEqual([]);
    expect(summary({ research: { plan }, legacyPlanCurrent: true }).lines[1]?.text).toBe(
      plan.next_step,
    );
  });

  it('reads the Sweet Spot match and the v13 question without inventing a v13 constraint', () => {
    expect(
      summary({
        research: {
          plan_details_revision: 4,
          plan: {
            ...plan,
            match: {
              prospect_problem: 'Scheduling',
              best_fit: 'Guidance',
              evidence: [],
              why_now: null,
              next_step: 'Ask about the calendar.',
            },
          },
        },
      }).lines.at(-1)?.text,
    ).toBe('Ask about the calendar.');
    expect(
      summary({
        research: {
          plan_details_revision: 4,
          plan_v13: {
            conversation_point: 'Scheduling',
            homework_fact_id: null,
            homework_omitted_reason: 'not_given',
            fact_changes_advice: null,
            useful_action: 'Make a checklist',
            best_service: 'Guidance',
            question: 'Who owns scheduling?',
            never_mention: [],
          },
        },
      }).lines,
    ).toMatchObject([{ id: 'next', text: 'Who owns scheduling?' }]);
  });

  it('filters private details from every automatic source, and shows the rep’s own words as written', () => {
    const privateNote = 'سِر العمل';
    const result = summary({
      research: { plan: { ...plan, never_mention: ['hidden project'] }, plan_details_revision: 3 },
      edits: { version: crypto.randomUUID(), next: 'Ask about the hidden project.' },
      privateNote,
      topics: ['سر العمل', 'Hidden project', 'Scheduling'],
      questions: ['Can you mention سر العمل?'],
    });
    expect(result.kept).toBe(1);
    expect(result.lines).toMatchObject([
      { id: 'asked', text: 'Scheduling' },
      { id: 'next', text: 'Ask about the hidden project.', source: 'You wrote this', own: true },
    ]);
    expect(JSON.stringify(result.lines[0])).not.toMatch(/hidden project|سر العمل/i);
  });

  it('never shows our own system text, or opening a link, as something they asked for', () => {
    const copyFailed = 'Copy not sent. Please email the visitor.';
    const topics = ['Scheduling'];
    for (const note of ['Email requested. Morning', `Email requested. ${copyFailed}`, copyFailed])
      expect(summary({ topics, cardNotes: [note] }).lines[0]?.label).toBe('You talked about');
    expect(summary({ topics, cardNotes: [`Send prices ${copyFailed}`] }).lines[0]?.text).toBe(
      'Send prices',
    );
    expect(summary({ topics, taps: ['booking_opened'] }).lines[0]?.label).toBe('You talked about');
    expect(summary({ topics, taps: ['page_unclear'] }).lines[0]?.label).toBe('Asked for');
  });

  it('keeps own wording through a new plan and restores the automatic line after Clear', () => {
    const research = { plan: { ...plan, next_step: 'Who owns this?' }, plan_details_revision: 4 };
    const version = crypto.randomUUID();
    expect(
      summary({ research, edits: { version, next: 'My question?' } }).lines.at(-1),
    ).toMatchObject({
      text: 'My question?',
      source: 'You wrote this',
    });
    expect(summary({ research, edits: { version } }).lines.at(-1)?.text).toBe('Who owns this?');
  });

  it('preserves long Arabic text in a direction-aware, two-line row and validates edit length', () => {
    const text = 'كيف يمكننا ترتيب الاجتماع وتبادل التفاصيل؟ '.repeat(16).trim();
    const result = summary({ questions: [text] });
    const markup = renderToStaticMarkup(
      <NeedsSummary summary={result} sessionId="test" revision={4} onTopics={() => {}} />,
    );
    expect(markup).toContain(`dir="auto" class="line-clamp-2 wrap-anywhere">${text}`);
    const body = { line: 'asked', revision: 4, version: null };
    expect(needsSummaryEdit.safeParse({ ...body, text }).success).toBe(false);
    expect(
      needsSummaryEdit.safeParse({ ...body, text: 'كيف يمكننا ترتيب الاجتماع؟' }).success,
    ).toBe(true);
  });
});
