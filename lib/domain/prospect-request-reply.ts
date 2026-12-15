import { linkedinHref } from './linkedin';
import { normaliseProspectContact } from './prospect-answers';
import { isRequestMessageNumber, type RequestChannel } from './prospect-requests-view';

/** Only the requested channel and a fixed reply; opening it never records a send. */
export function requestReplyLink(input: {
  channel: RequestChannel;
  contact: string;
  prospectName: string | null;
  repFullName: string;
  businessName: string | null;
  eventName: string | null;
  pageUrl: string;
}): { href: string; label: string } | null {
  if (/[\p{Cc}\p{Cf}]/u.test(input.contact)) return null;
  if (input.channel === 'linkedin') {
    // Their profile only: there is nothing to pre-fill, the rep writes the message in LinkedIn.
    const href = linkedinHref(input.contact);
    return href ? { href, label: 'LinkedIn profile' } : null;
  }
  const parsed = normaliseProspectContact(input.contact);
  const contact = input.channel === 'email' ? parsed?.email : parsed?.phone;
  if (!contact) return null;
  if (input.channel === 'call') return { href: `tel:${contact}`, label: `Call ${contact}` };
  if (input.channel !== 'email' && !isRequestMessageNumber(contact)) return null;

  // These fields are saved by the rep; control characters must still never reach a URI.
  const fields = [input.prospectName, input.repFullName, input.businessName, input.eventName];
  if (
    fields.some(
      (value) =>
        value && (value.length > 300 || /[\p{Cc}\p{Cf}]/u.test(value) || !value.isWellFormed()),
    )
  )
    return null;
  if (
    input.pageUrl.length > 2048 ||
    /[\p{Cc}\p{Cf}\\]/u.test(input.pageUrl) ||
    !input.pageUrl.isWellFormed()
  )
    return null;
  let page: URL;
  try {
    page = new URL(input.pageUrl);
  } catch {
    return null;
  }
  if (
    !['https:', 'http:'].includes(page.protocol) ||
    !page.hostname ||
    page.username ||
    page.password
  )
    return null;

  const prospectFirst = input.prospectName?.trim().split(/\s+/)[0] || 'there';
  const repFirst = input.repFullName.trim().split(/\s+/)[0] || 'the team';
  const business = input.businessName?.trim() || 'our business';
  const event = input.eventName?.trim() || 'the event';
  const text = `Hi ${prospectFirst}, it's ${repFirst} from ${business}. You asked me to send the details from our chat at ${event}: ${page.href}. Reply stop and I won't message again.`;
  const body = encodeURIComponent(text);
  if (input.channel === 'whatsapp')
    return { href: `https://wa.me/${contact.slice(1)}?text=${body}`, label: `WhatsApp ${contact}` };
  return input.channel === 'email'
    ? { href: `mailto:${encodeURIComponent(contact)}?body=${body}`, label: `Email ${contact}` }
    : { href: `sms:${contact}?body=${body}`, label: `Text ${contact}` };
}
