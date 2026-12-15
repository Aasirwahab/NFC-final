import {
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js';
import { z } from 'zod';
import { linkedinProfileHref } from './linkedin';
import { normaliseProspectContact } from './prospect-answers';
import {
  isRequestMessageNumber,
  looksLikeRequestContact,
  requestChannels,
  type RequestChannel,
} from './prospect-requests-view';

export {
  REQUEST_CONSENT_VERSION,
  requestChannels,
  channelLabels,
  channelField,
  bestTimeLabels,
  requestConsent,
  type RequestChannel,
  type RequestKind,
  type BestTime,
} from './prospect-requests-view';

/** Channel is part of the consent: an email cannot silently become a text. */
export function normaliseRequestContact(
  channel: RequestChannel,
  value: string,
  defaultCountry?: CountryCode,
): string | null {
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  if (channel === 'email') return normaliseProspectContact(value)?.email ?? null;
  if (channel === 'call') return normaliseProspectContact(value)?.phone ?? null;
  if (channel === 'linkedin') return linkedinContact(value);
  if (!looksLikeRequestContact(channel, value)) return null;

  const number = value
    .trim()
    .replace(/[ ().-]/g, '')
    .replace(/^00/, '+');
  const phone = parsePhoneNumberFromString(number, { defaultCountry, extract: false });
  return phone?.isPossible() && isRequestMessageNumber(phone.number) ? phone.number : null;
}

/** A pasted LinkedIn profile link, with or without the scheme, as the canonical /in/ URL. */
function linkedinContact(value: string): string | null {
  const trimmed = value.trim().replace(/^http:\/\//i, '');
  const url = linkedinProfileHref(/^https:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  return url && url.length <= 254 ? url : null;
}

/** Prefer the visitor’s explicit region. A language alone does not identify a country. */
export function requestCountry(
  acceptLanguage: string | null,
  timezone: string,
): CountryCode | undefined {
  const languages = (acceptLanguage ?? '').split(',').map((entry) => {
    const [tag, quality] = entry.trim().split(';');
    return { tag, weight: quality === undefined ? 1 : Number(quality.trim().replace(/^q=/i, '')) };
  });
  for (const { tag, weight } of languages.sort((a, b) => b.weight - a.weight)) {
    if (!tag || !(weight > 0 && weight <= 1)) continue;
    try {
      const region = new Intl.Locale(tag).region;
      if (region && isSupportedCountry(region)) return region;
    } catch {
      // Ignore malformed language tags.
    }
  }
  return timezone === 'Europe/London' ? 'GB' : undefined;
}

const requestBody = z
  .object({
    kind: z.enum(['call', 'details']),
    channel: z.enum(requestChannels),
    contact: z.string().min(1).max(254),
    bestTime: z.enum(['today', 'tomorrow_morning', 'this_week']).nullable().optional(),
    consent: z.literal(true),
  })
  .strict()
  .refine((value) => (value.kind === 'call') === (value.channel === 'call'), {
    path: ['channel'],
  });

export function prospectRequestSchema(defaultCountry?: CountryCode) {
  return requestBody.transform((value, ctx) => {
    const contact = normaliseRequestContact(value.channel, value.contact, defaultCountry);
    if (contact === null) {
      ctx.addIssue({ code: 'custom', path: ['contact'], message: 'Invalid contact' });
      return z.NEVER;
    }
    return { ...value, contact };
  });
}
