import { hasContact } from '@/lib/capture/lead-validation';
import type { BoardSession } from '@/lib/db/rep';
import { profileSearchable } from '@/lib/lookup/picker-state';
import { isActiveBooking } from '@/lib/rep/board';

type ContactLead = Pick<
  BoardSession,
  | 'prospect_name'
  | 'prospect_company'
  | 'memorable_info'
  | 'problems'
  | 'custom_problems'
  | 'linkedin_url'
  | 'prospect_email'
  | 'prospect_phone'
  | 'prospect_submitted_email'
  | 'prospect_submitted_phone'
  | 'followup_outcome'
> & {
  bookings: readonly { status: string }[];
  status?: string;
  erasure_requested_at?: string | null;
};

export function needsContact(lead: ContactLead): boolean {
  // Board reads already exclude voided and erasing sessions.
  if (
    lead.status === 'voided' ||
    lead.erasure_requested_at ||
    lead.followup_outcome === 'dropped' ||
    lead.bookings.some(isActiveBooking)
  )
    return false;

  return (
    Boolean(
      lead.prospect_name?.trim() ||
      lead.prospect_company?.trim() ||
      lead.memorable_info?.trim() ||
      lead.custom_problems?.trim() ||
      lead.problems?.some((problem) => problem.trim()),
    ) &&
    !hasContact({
      linkedin: lead.linkedin_url ?? '',
      email: lead.prospect_email ?? '',
      phone: lead.prospect_phone ?? '',
      submittedEmail: lead.prospect_submitted_email,
      submittedPhone: lead.prospect_submitted_phone,
    })
  );
}

export function recoveryLeads(sessions: BoardSession[]) {
  const identified = (lead: BoardSession) =>
    Number(Boolean(lead.prospect_name?.trim() && lead.prospect_company?.trim()));
  return sessions
    .filter(needsContact)
    .sort(
      (a, b) =>
        Number(Boolean(b.first_viewed_at)) - Number(Boolean(a.first_viewed_at)) ||
        identified(b) - identified(a) ||
        Date.parse(b.registered_at) - Date.parse(a.registered_at) ||
        a.id.localeCompare(b.id),
    );
}

export function recoveryAction(name: string | null, company: string | null) {
  if (profileSearchable(name ?? '', company ?? ''))
    return { label: 'Search LinkedIn', target: '&recovery=linkedin' };
  if (name?.trim() && !company?.trim()) return { label: 'Add their company', target: '#company' };
  return { label: 'Add phone or email', target: '#email' };
}

/** Consume the link before searching so Back and refresh cannot repeat it. */
export function startRecoverySearch(search: () => void) {
  // Wait for the picker to register and let a discarded effect cancel before searching.
  const timer = setTimeout(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('recovery') !== 'linkedin') return;
    // Keep a marker so unfinished captures don't resume auto-search on refresh.
    url.searchParams.set('recovery', 'searched');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    search();
  }, 0);
  return () => clearTimeout(timer);
}
