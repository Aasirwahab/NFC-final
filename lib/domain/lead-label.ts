import { parseContactFormAnswers } from './contact-form';
import { linkedinProfileHref } from './linkedin';

type LeadIdentity = {
  prospect_name?: string | null;
  prospect_company?: string | null;
  linkedin_url?: string | null;
  prospect_form_answers?: unknown;
  card_leads?: { name: string | null; company: string | null; created_at?: string }[] | null;
};

/** Only session-linked submissions belong to this lead; a card can have other visitors. */
export function leadIdentity(lead: LeadIdentity): { name: string | null; company: string | null } {
  const submissions = [...(lead.card_leads ?? [])].sort((a, b) =>
    (b.created_at ?? '').localeCompare(a.created_at ?? ''),
  );
  const answers = parseContactFormAnswers(lead.prospect_form_answers);
  const answer = (...labels: string[]) =>
    answers
      .find((item) => labels.includes(item.label.trim().toLowerCase()) && item.value.trim())
      ?.value.trim();
  return {
    // A rep's correction takes priority over the prospect's submitted answer.
    name:
      lead.prospect_name?.trim() ||
      answer('name', 'full name', 'your name') ||
      submissions.find((s) => s.name?.trim())?.name?.trim() ||
      null,
    company:
      lead.prospect_company?.trim() ||
      answer('company', 'company name') ||
      submissions.find((s) => s.company?.trim())?.company?.trim() ||
      null,
  };
}

export function leadLabel(lead: LeadIdentity): string {
  const { name, company } = leadIdentity(lead);
  const identity = name || company;
  if (identity) return identity;
  const profile = linkedinProfileHref(lead.linkedin_url ?? null);
  if (!profile) return 'New lead';
  try {
    const handle = decodeURIComponent(profile.split('/').at(-1) ?? '')
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
      .trim();
    if (handle) return handle;
  } catch {
    // Older links can contain malformed percent escapes.
  }
  return 'New lead';
}

export const LEAD_IDENTITY_COLUMNS =
  'prospect_form_answers, card_leads!card_leads_session_id_fkey(name, company, created_at)';

export function withLeadIdentity<T extends LeadIdentity>(lead: T): T {
  const identity = leadIdentity(lead);
  return { ...lead, prospect_name: identity.name, prospect_company: identity.company };
}
