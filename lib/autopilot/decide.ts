import { domainFromEmail, domainFromWebsite, companyWords } from '@/lib/enrich/domain';
import { hasConversation } from '@/lib/domain/pitch';
import { cardServesPage, isHeld } from '@/lib/domain/render-state';
import { emailDomain, suggestedDomain } from './address';
import { recipientKey, sameRecipient } from './message';
import { APPROVALS_NEEDED, type Decision, type Facts, type SendKind } from './types';

/**
 * Whether one message goes, waits for the rep, or never goes. PURE: the same facts always give the
 * same answer, and every line of the brief is a row in tests/unit/autopilot-decide.test.ts.
 *
 * Asked when planning and again right before sending. Anything unclear holds: a held message costs
 * the rep a tap, a wrong one costs them the person.
 */

/** "No reply yet" is only as good as when it was said. Longer than the wait for the next send time. */
export const NO_REPLY_VALID_MS = 26 * 3_600_000;

const plain = (text: string | null | undefined) =>
  (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Words of a name, without titles. */
const nameWords = (name: string | null) =>
  plain(name)
    .split(/[^\p{L}]+/u)
    .filter((word) => word && !['mr', 'mrs', 'ms', 'miss', 'dr', 'prof'].includes(word));

/**
 * Prefer the address they provided with consent. The database supplies the rep's saved address
 * or an accepted finder result as the fallback.
 */
export function chooseAddress(
  session: Facts['session'],
): { email: string; own: boolean; callback?: boolean } | null {
  const submitted = session.prospect_submitted_email?.trim();
  if (submitted && session.prospect_consent_at && !session.email_copy_only)
    return { email: submitted, own: true, callback: session.callback_requested };
  const saved = session.prospect_email?.trim();
  return saved ? { email: saved, own: Boolean(session.capture_email_shared) } : null;
}

/**
 * Whose address it looks like. 'work' needs evidence: the domain is the company's website or its
 * name. A free mail provider is 'personal'. A company named after the person may be a sole trader,
 * who has a private person's rights, so that is 'unknown' too.
 */
export function addressKind(
  email: string,
  lead: { name: string | null; company: string | null; website: string | null },
): 'work' | 'personal' | 'unknown' {
  const domain = domainFromEmail(email);
  if (!domain) return 'personal';
  const words = companyWords(lead.company);
  const surname = nameWords(lead.name).slice(1).at(-1);
  if (surname && (words.includes(surname) || (surname.length > 3 && domain.includes(surname))))
    return 'unknown';
  const site = domainFromWebsite(lead.website);
  if (site && (site === domain || domain.endsWith(`.${site}`))) return 'work';
  const joined = words.join('');
  if (joined.length < 3) return 'unknown';
  const labels = domain.split('.').slice(0, -1);
  const first = words[0]!;
  return labels.some(
    (label) =>
      label === joined ||
      label === words.join('-') ||
      (joined.length >= 5 && label.includes(joined)) ||
      (first.length >= 5 && label === first),
  )
    ? 'work'
    : 'unknown';
}

const ROLE_MAILBOX =
  /^(info|sales|hello|contact|office|admin|enquiries|inquiries|support|team|mail|accounts|hr|jobs|marketing)$/;

/** Whether the name could be wrong, or not be the person behind the address. */
export function nameIsDoubtful(name: string | null, email: string): boolean {
  const words = nameWords(name);
  if (!words.length || words[0]!.length < 2 || /[\d@/\\<>]/.test(name ?? '')) return true;
  if (/^(unknown|unnamed|test|guest|visitor|n a|na|none|someone|lead)$/.test(words.join(' ')))
    return true;
  const local = plain(email.split('@')[0]).replace(/\+.*$/, '');
  if (ROLE_MAILBOX.test(local)) return true;
  // sarah.jones@ on a lead called Tom Smith: two whole words, and neither is theirs.
  const parts = local.split(/[._-]+/).filter((part) => /^[a-z]{2,}$/.test(part));
  if (parts.length < 2) return false;
  return !parts.some((part) =>
    words.some((word) => word === part || word.startsWith(part) || part.startsWith(word)),
  );
}

/** ella@ or e.moss@ for Ella Moss. A forwarded link can bring in someone else's address. */
function addressNamesThem(name: string | null, email: string): boolean {
  const local = plain(email.split('@')[0]).split('+')[0]!;
  const parts = local.split(/[._-]+/);
  const words = nameWords(name);
  if (words.some((word) => word.length >= 3 && parts.includes(word))) return true;
  // Allow a full joined name, never a substring or a plus alias.
  return words.length > 1 && words.join('') === local;
}

export function decide(
  kind: SendKind,
  f: Facts,
  ctx: { now: number; approved: boolean; seesReplies: boolean },
): Decision {
  const { session, settings, send } = f;
  const stop = (reason: Extract<Decision, { action: 'stop' }>['reason']): Decision => ({
    action: 'stop',
    reason,
  });
  const hold = (reason: Extract<Decision, { action: 'hold' }>['reason']): Decision => ({
    action: 'hold',
    reason,
  });

  // ---- never
  if (session.status !== 'active' || session.erasure_requested_at) return stop('removed');
  if (f.do_not_contact) return stop(f.do_not_contact);
  if (session.followup_outcome === 'dropped') return stop('opted_out');
  if (session.followup_outcome === 'replied' || f.asked) return stop('replied');
  if (f.booked) return stop('booked');
  // Any outcome this code does not know closes the follow-up too.
  if (session.followup_outcome) return stop('met_in_person');
  if (kind === 'first' && session.followup_sent_at) return stop('sent_by_hand');
  if (kind === 'nudge' && f.first?.state !== 'sent') return stop('no_first');
  const address = chooseAddress(session);
  // A request to get back to them authorizes one answer.
  if (kind === 'nudge' && address?.callback) return stop('callback_answered');

  // ---- not without the rep
  const cleared = send?.cleared ?? [];
  if (send?.rep_hold) return hold('rep_hold');
  if (!settings?.enabled || settings.paused_at) return hold('paused');
  const saved = Boolean(session.details_completed_at || session.details_revision);
  const talked = session.has_typed_conversation || hasConversation({ problems: session.problems });
  if (!saved || (!talked && !f.offer)) return hold('no_topic');
  if (!address) return hold('no_email');
  if (!emailDomain(address.email) || suggestedDomain(address.email)) return hold('check_email');
  const firstRecipientMatches =
    kind === 'nudge' &&
    sameRecipient(f.first?.source_key ?? null, recipientKey(session.prospect_name, address.email));
  if (kind === 'nudge' && !firstRecipientMatches) return stop('recipient_changed');
  const clearedForRecipient = (reason: string) =>
    cleared.includes(reason) || (firstRecipientMatches && f.first?.cleared.includes(reason));
  const doubtful = nameIsDoubtful(session.prospect_name, address.email);
  if (doubtful && !clearedForRecipient('doubtful_name')) return hold('doubtful_name');
  const type = addressKind(address.email, {
    name: session.prospect_name,
    company: session.prospect_company,
    website: session.prospect_website,
  });
  if (!address.own) {
    if (type === 'personal') return hold('personal_address');
    if (type === 'unknown' && !clearedForRecipient('unknown_address'))
      return hold('unknown_address');
  }
  const sameSaved = session.prospect_email?.trim().toLowerCase() === address.email.toLowerCase();
  const corroborated =
    (address.callback && addressNamesThem(session.prospect_name, address.email)) ||
    (sameSaved && (address.own || (type === 'work' && !doubtful && session.rep_email_reviewed)));
  if (!corroborated && !clearedForRecipient('unconfirmed_address'))
    return hold('unconfirmed_address');
  if (
    kind === 'first' &&
    (f.earlier_contact || f.handed_off) &&
    !cleared.includes('earlier_contact')
  )
    return hold('earlier_contact');
  // The message links to the page, so the page must be one the prospect may see.
  if (
    talked &&
    (f.card?.lead_page || (f.card && cardServesPage(f.card))) &&
    isHeld(f.rep?.review_before_live ?? false, session)
  )
    return hold('page_review');
  if (f.mailbox?.status !== 'connected') return hold('mailbox');
  if (kind === 'nudge' && !ctx.seesReplies) {
    const said = Date.parse(send?.no_reply_confirmed_at ?? '');
    if (!(ctx.now - said < NO_REPLY_VALID_MS)) return hold('reply_unknown');
  }
  if (
    !ctx.approved &&
    (settings.approved_count < APPROVALS_NEEDED ||
      send?.counted_approval ||
      send?.batch_review_required)
  )
    return hold('needs_approval');
  return { action: 'send' };
}
