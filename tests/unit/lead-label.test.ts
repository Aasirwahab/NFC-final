import { describe, expect, it } from 'vitest';
import { leadIdentity, leadLabel, withLeadIdentity } from '@/lib/domain/lead-label';

describe('rep lead labels', () => {
  it('prefers a saved session name, then a contact answer, then a linked card lead', () => {
    const card_leads = [{ name: ' Card visitor ', company: 'Card Co', created_at: '2026-01-01' }];
    const prospect_form_answers = [{ label: 'Name', value: 'Contact name' }];
    expect(leadLabel({ prospect_name: ' Rep name ', prospect_form_answers, card_leads })).toBe(
      'Rep name',
    );
    expect(leadLabel({ prospect_name: ' ', prospect_form_answers, card_leads })).toBe(
      'Contact name',
    );
    expect(leadLabel({ card_leads })).toBe('Card visitor');
    expect(withLeadIdentity({ prospect_name: null, card_leads }).prospect_name).toBe(
      'Card visitor',
    );
  });

  it.each(['name', 'FULL NAME', 'Your Name'])(
    'recognizes the %s answer case-insensitively',
    (label) => {
      const prospect_form_answers = [{ label, value: 'Submitted' }];
      expect(leadLabel({ prospect_form_answers })).toBe('Submitted');
      expect(leadLabel({ prospect_name: 'Corrected', prospect_form_answers })).toBe('Corrected');
    },
  );

  it.each(['COMPANY', 'Company Name'])('recognizes the %s company answer', (label) => {
    expect(leadIdentity({ prospect_form_answers: [{ label, value: 'Acme' }] }).company).toBe(
      'Acme',
    );
  });

  it('uses a company only after every name, then New lead', () => {
    expect(
      leadLabel({ prospect_company: 'Company', card_leads: [{ name: 'Jane', company: null }] }),
    ).toBe('Jane');
    expect(leadLabel({ prospect_form_answers: [{ label: 'Company', value: ' Acme ' }] })).toBe(
      'Acme',
    );
    expect(leadLabel({ prospect_name: ' ', prospect_company: '' })).toBe('New lead');
    expect(leadIdentity({ card_leads: [{ name: ' ', company: 'Acme' }] }).company).toBe('Acme');
  });
});
