import type { Row } from '@/lib/db/types';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import { emailHref, phoneHref } from '@/lib/landing/contact-links';

export function hasContact(input: {
  phone: string;
  email: string;
  linkedin: string;
  submittedPhone?: string | null;
  submittedEmail?: string | null;
}): boolean {
  return [
    phoneHref(input.phone),
    emailHref(input.email),
    linkedinProfileHref(input.linkedin),
    phoneHref(input.submittedPhone),
    emailHref(input.submittedEmail),
  ].some(Boolean);
}

export function leadSaveError(input: {
  name: string;
  company: string;
  note: string;
  topic: string;
  problems: string[];
  phone: string;
  email: string;
  linkedin: string;
  website: string;
}): string | null {
  if (
    !input.email.trim() &&
    !input.phone.trim() &&
    !input.linkedin.trim() &&
    !input.website.trim() &&
    !input.name.trim() &&
    !input.company.trim() &&
    !input.note.trim() &&
    !input.topic.trim() &&
    input.problems.length === 0
  )
    return 'Add a name, company or note before saving.';
  if (
    input.phone.trim() &&
    (!/^[+\d\s().-]+$/.test(input.phone.trim()) || input.phone.replace(/\D/g, '').length < 7)
  )
    return 'Enter a valid phone number.';
  return null;
}

/** A photo-only draft can have a server revision before there is a person to open. */
export function hasSavedLead(
  session: Pick<
    Row<'sessions'>,
    | 'details_completed_at'
    | 'details_revision'
    | 'prospect_name'
    | 'prospect_company'
    | 'prospect_email'
    | 'prospect_phone'
    | 'linkedin_url'
    | 'prospect_website'
    | 'prospect_submitted_email'
    | 'prospect_submitted_phone'
    | 'memorable_info'
    | 'problems'
    | 'custom_problems'
  >,
): boolean {
  return Boolean(
    session.details_completed_at ||
    (session.details_revision &&
      [
        session.prospect_name,
        session.prospect_company,
        session.prospect_email,
        session.prospect_phone,
        session.linkedin_url,
        session.prospect_website,
        session.prospect_submitted_email,
        session.prospect_submitted_phone,
        session.memorable_info,
        session.custom_problems,
        ...(session.problems ?? []),
      ].some((value) => value?.trim())),
  );
}
