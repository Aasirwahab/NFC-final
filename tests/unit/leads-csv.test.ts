import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LEAD_FIELDS_EXPORTED,
  LEAD_FIELDS_NEVER_EXPORTED,
  csvCell,
  leadsCsv,
  type LeadRow,
} from '@/lib/domain/leads-csv';

const row: LeadRow = {
  card_id: 'c1',
  event_sequence_number: 3,
  colour_tag: 'red',
  prospect_name: 'Tom',
  prospect_company: 'Acme',
  prospect_email: 't@x.co',
  prospect_phone: null,
  linkedin_url: null,
  prospect_website: null,
  problems: ['a', 'b'],
  custom_problems: null,
  registered_at: '2026-12-01T10:00:00Z',
  first_viewed_at: null,
  booked: true,
  prospect_submitted_email: null,
  prospect_submitted_phone: null,
  event_name: 'Expo',
  niche: 'Dental',
  prospect_form_answers: [
    { label: 'Budget?', value: 'Small' },
    { label: 'Role', value: '=cmd()' },
  ],
  preferred_channel: 'whatsapp',
  followup_sent_at: '2026-12-02T09:00:00Z',
  followup_outcome: 'replied',
  request: {
    channel: 'call',
    kind: 'call',
    created_at: '2026-12-01T11:00:00Z',
    best_time: 'today',
    contact_value: '+44 7700 900456',
  },
};

describe('leadsCsv', () => {
  it('keeps the original columns first and appends the new ones', () => {
    const [header] = leadsCsv([row]).split('\r\n');
    expect(header).toBe(
      'card,colour,name,company,email,phone,linkedin,website,problems,registered_at,opened_at,booked,prospect_submitted_email,prospect_submitted_phone,event,category,prospect_answers,preferred_channel,followup_sent_at,followup_outcome,request,request_best_time,request_contact',
    );
  });

  it('writes the new cells, flattening the prospect answers', () => {
    const line = leadsCsv([row]).split('\r\n')[1]!;
    expect(line).toContain(',Expo,Dental,Budget? Small; Role: =cmd(),whatsapp,');
    expect(line).toContain(",replied,call call 2026-12-01T11:00:00Z,today,'+44 7700 900456");
  });

  it('leaves new cells blank when absent, and never exports the private note', () => {
    const blank = {
      ...row,
      event_name: null,
      niche: null,
      prospect_form_answers: null,
      preferred_channel: null,
      followup_sent_at: null,
      followup_outcome: null,
      request: null,
      memorable_info: 'secret note',
    } as LeadRow;
    const csv = leadsCsv([blank]);
    expect(csv.endsWith(',yes,,,,,,,,,,,')).toBe(true);
    expect(csv).not.toContain('secret note');
  });

  it('guards formula injection', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    const csv = leadsCsv([{ ...row, niche: '@evil', preferred_channel: '+x' }]);
    expect(csv).toContain("'@evil");
    const answers = leadsCsv([
      { ...row, prospect_form_answers: [{ label: '=SUM(1)', value: 'x' }] },
    ]);
    expect(answers).toContain("'=SUM(1): x");
    expect(csv).toContain("'+x");
  });
});

describe('formula guard', () => {
  it.each(['\n=1+1', '  =cmd', '\t@x', '\r-1', ' \n+SUM(A1)', '=1', '@x'])(
    'neutralises %j',
    (v) => {
      expect(csvCell(v).replace(/^"/, '').startsWith("'")).toBe(true);
    },
  );
  it('leaves ordinary text alone', () => {
    expect(csvCell('a=b')).toBe('a=b');
    expect(csvCell('  hello')).toBe('  hello');
  });
});

describe('every lead field has an export decision', () => {
  // The rep-facing UI reads lead and request columns by name (property reads and
  // destructuring alike), so scan every source file there for the column names of
  // sessions and prospect_requests instead of guessing at access patterns.
  const types = readFileSync('lib/db/types.ts', 'utf8');
  const columns = (table: string): string[] => {
    const start = types.indexOf(`      ${table}: {\n        Row: {`);
    const end = types.indexOf('};', start);
    return [...types.slice(start, end).matchAll(/^\s+([a-z_]+):/gm)].map((m) => m[1]!).slice(1);
  };
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return files(path);
      return /\.tsx?$/.test(e.name) ? [path] : [];
    });
  // Plus the read helpers that rename columns for the UI (contact_value -> contact).
  const source = [
    ...files('app/(app)'),
    ...files('components'),
    'lib/db/requests.ts',
    'lib/db/results.ts',
  ]
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  const shown = new Set(
    [...columns('sessions'), ...columns('prospect_requests')].filter((c) =>
      new RegExp(`\\b${c}\\b`).test(source),
    ),
  );
  for (const extra of ['event_name', 'request', 'booked']) shown.add(extra);

  it('reads the table columns it scans for', () => {
    expect(columns('sessions')).toContain('memorable_info');
    expect(columns('prospect_requests')).toContain('best_time');
    expect(shown.has('best_time')).toBe(true);
    expect(shown.has('memorable_info')).toBe(true);
    expect(shown.has('contact_value')).toBe(true);
  });

  it('is a CSV column or on the never-exported list, never neither', () => {
    const decided = new Set<string>([
      ...LEAD_FIELDS_EXPORTED,
      ...Object.keys(LEAD_FIELDS_NEVER_EXPORTED),
    ]);
    const undecided = [...shown].filter((f) => !decided.has(f));
    expect(undecided).toEqual([]);
  });

  it('never lists a field as both, and keeps the private note out', () => {
    for (const f of LEAD_FIELDS_EXPORTED) expect(LEAD_FIELDS_NEVER_EXPORTED).not.toHaveProperty(f);
    expect(LEAD_FIELDS_NEVER_EXPORTED).toHaveProperty('memorable_info');
    expect(LEAD_FIELDS_EXPORTED).not.toContain('memorable_info');
  });
});
