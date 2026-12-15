import { normalisePhone } from '@/lib/domain/phone';
import { linkedinHref } from '@/lib/domain/linkedin';
import { publicWebsiteHref } from '@/lib/domain/public-profile';

/** The rep's direct contact buttons. Only values that validate become a link. */
export type ContactLink = {
  kind: 'call' | 'email' | 'linkedin' | 'website';
  label: string;
  href: string;
};

// Plain address only: no ?, #, & or % that a mail client would read as extra fields.
const EMAIL = /^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

/** `tel:` link for a number of 7 to 15 digits; null for anything else. */
export function phoneHref(value: string | null | undefined): string | null {
  const raw = value?.trim();
  if (!raw || !/^\+?[\d\s().-]+$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return null;
  return `tel:${raw.startsWith('+') ? '+' : ''}${digits}`;
}

export function whatsappHref(phone: string | null | undefined): string | null {
  const value = normalisePhone(phone ?? '');
  return value ? `https://wa.me/${value.replace(/\D/g, '')}` : null;
}

export function emailHref(value: string | null | undefined): string | null {
  const raw = value?.trim();
  return raw && raw.length <= 254 && EMAIL.test(raw) ? `mailto:${raw}` : null;
}

export function contactLinks(rep: {
  phone?: string | null;
  contactEmail?: string | null;
  linkedinUrl?: string | null;
  website?: string | null;
}): ContactLink[] {
  const links: ContactLink[] = [];
  const tel = phoneHref(rep.phone);
  if (tel) links.push({ kind: 'call', label: 'Call', href: tel });
  const mail = emailHref(rep.contactEmail);
  if (mail) links.push({ kind: 'email', label: 'Email', href: mail });
  const linkedin = linkedinHref(rep.linkedinUrl ?? null);
  if (linkedin) links.push({ kind: 'linkedin', label: 'LinkedIn', href: linkedin });
  const website = publicWebsiteHref(rep.website);
  if (website) links.push({ kind: 'website', label: 'Website', href: website });
  return links;
}
