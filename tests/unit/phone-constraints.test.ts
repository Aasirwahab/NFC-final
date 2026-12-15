import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normaliseCardLead } from '@/lib/domain/card-lead';
import { normaliseRequestContact } from '@/lib/domain/prospect-requests';

/** The regexes are read out of the migrations, so the test follows the SQL. */
function sqlRegex(file: string, pattern: RegExp): RegExp {
  const match = readFileSync(`supabase/migrations/${file}`, 'utf8').match(pattern);
  if (!match) throw new Error(`no phone check in ${file}`);
  return new RegExp(match[1]!);
}

const callCheck = sqlRegex(
  '20261207090000_prospect_requests_call_phone.sql',
  /channel = 'call' then contact_value ~ '([^']+)'/,
);
const leadCheck = sqlRegex('20261204110000_card_leads.sql', /phone ~ '([^']+)'\)/);

const samples = [
  '020 7946 0958', // UK landline
  '07700 900123', // UK mobile
  '+1 (415) 555-0132', // international
  '0033 6 12 34 56 78', // 00 prefix
  '06 12 34 56 78', // unknown country, bare digits
];

describe('phone constraints accept what the normalisers produce', () => {
  it.each(samples)('call request: %s', (raw) => {
    const out = normaliseRequestContact('call', raw);
    expect(out).not.toBeNull();
    expect(out).toMatch(callCheck);
  });
  it.each(samples)('card lead: %s', (raw) => {
    const lead = normaliseCardLead({ name: 'A', email: 'a@b.co', phone: raw, consent: true });
    expect(lead?.phone).toMatch(leadCheck);
  });
});
