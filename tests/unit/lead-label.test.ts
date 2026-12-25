import { describe, expect, it } from 'vitest';
import { leadIdentity, leadLabel, withLeadIdentity } from '@/lib/domain/lead-label';
import { leadTitle } from '@/lib/rep/board';
import { dueFollowups } from '@/lib/rep/today';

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

  it('uses a readable LinkedIn handle for rep labels without turning it into a name', () => {
    const lead = {
      id: 'lead-a',
      prospect_name: null,
      linkedin_url: 'https://www.linkedin.com/in/example-badge-413',
    };
    expect(leadTitle(lead)).toBe('example badge 413');
    expect(
      dueFollowups(
        [
          {
            session_id: lead.id,
            channel: 'linkedin',
            draft_version_id: 'v1',
            due_at: '2026-12-24T09:00:00Z',
          },
        ],
        [lead],
        Date.parse('2026-12-24T10:00:00Z'),
      )[0]?.name,
    ).toBe('example badge 413');
    expect(leadLabel({ ...lead, prospect_company: 'Example Co' })).toBe('Example Co');
    expect(leadLabel({ linkedin_url: 'https://www.linkedin.com/in/%FE' })).toBe('New lead');
    expect(withLeadIdentity(lead).prospect_name).toBeNull();
  });
});
