import { linkedinProfileHref } from '@/lib/domain/linkedin';
import { parseBookingUrl } from '@/lib/booking/link';
import { publicWebsiteHref } from '@/lib/domain/public-profile';
import { ASCII_CONTROL } from '@/lib/domain/text';
import { domainFromEmail } from '@/lib/enrich/domain';
import { withHttps, splitContact } from './onboarding';
import type { SiteDrafts } from './site-draft';

export type Facts = Record<string, string>;
export const slots = [1, 2, 3];
// The reader can return six services. Keep the agent contract and the three steps per offer.
export const topicSlots = [1, 2, 3, 4, 5, 6];
export const limits: Record<string, number> = {
  name: 120,
  role: 120,
  company: 160,
  website: 300,
  booking_link: 300,
  linkedin: 300,
  one_line: 200,
  proof: 3000,
};
export const reviewLimits = { ...limits };
for (const i of topicSlots) {
  const fields = {
    ['topic' + i]: 200,
    ['headline' + i]: 100,
    ['price' + i]: 100,
    ['example_link' + i]: 300,
    ...(slots.includes(i) ? { ['question' + i]: 200, ['answer' + i]: 400 } : {}),
    ...Object.fromEntries(slots.map((j) => ['step' + i + '_' + j, 200])),
  };
  Object.assign(reviewLimits, fields);
  if (slots.includes(i)) Object.assign(limits, fields);
}

export const promptText = `Set me up for INSIGNAR. Only facts I told you. Unknowns blank. Never invent prices, links or customers. No private or health data or third-party people. Plain text only. Keep English keys, use my language for values. One key: value per line. Repeat numbered keys for 2 and 3, matching offers to topics. Reply only with this block:
INSIGNAR_SETUP
name:
role:
company:
website:
linkedin:
booking_link:
one_line:
topic1:
headline1:
price1:
example_link1:
step1_1:
step1_2:
step1_3:
question1:
answer1:
proof:
END_INSIGNAR`;

export function workDomain(email: string) {
  if (!/^[^@\s]+@[^@\s/:?#\\]+$/.test(email.trim())) return null;
  const host = domainFromEmail(email);
  return host &&
    !/(^|\.)(linkedin|lnkd|gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|aol|icloud|proton(mail)?|pm|gmx|yandex|mail|fastmail|tuta(nota)?|tutamail|web|qq|163|126|mailbox|posteo|rocketmail|hey|zoho|privaterelay\.appleid)\.(?:com?\.)?[a-z]{2,}$/i.test(
      host,
    )
    ? host
    : null;
}

export function checkFacts(input: Record<string, unknown>, review = false) {
  return validate(input, review ? reviewLimits : limits, review);
}

export function agentSeed(input: Facts) {
  return validate(input, limits, false, true).accepted;
}

function validate(
  input: Record<string, unknown>,
  allowed: Record<string, number>,
  review = false,
  keepBlanks = review,
) {
  const accepted: Facts = {},
    refused: Facts = Object.create(null);
  for (const [key, raw] of Object.entries(input)) {
    const max = review && key === 'contact' ? 254 : Object.hasOwn(allowed, key) ? allowed[key] : 0;
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!max) refused[key] = 'Unknown field';
    else if (
      typeof raw !== 'string' ||
      ASCII_CONTROL.test(value) ||
      /[<>\u202a-\u202e\u2066-\u2069]/.test(value)
    )
      refused[key] = 'Plain text only';
    else if (!value) {
      if (keepBlanks) accepted[key] = '';
    } else if (value.length > max) refused[key] = 'Maximum ' + max + ' characters';
    else if ((key === 'name' || key.startsWith('topic')) && value.length < 2)
      refused[key] = 'Use at least two characters';
    else if (key === 'contact' && !splitContact(value)) refused[key] = 'Enter a phone or email';
    else if (key === 'linkedin') {
      const profile = linkedinProfileHref(withHttps(value));
      if (profile) accepted[key] = profile;
      else refused[key] = 'Enter a LinkedIn profile link';
    } else if (key === 'website' || key === 'booking_link' || key.startsWith('example_link')) {
      const link = publicWebsiteHref(withHttps(value));
      if (
        !link ||
        link.length > max ||
        !link.startsWith('https://') ||
        !parseBookingUrl(link) ||
        /(^|\.)(linkedin\.com|lnkd\.in)$/i.test(new URL(link).hostname)
      )
        refused[key] = 'Check the HTTPS link';
      else accepted[key] = link;
    } else accepted[key] = value;
  }
  return { accepted, refused };
}
export function parseAnswer(text: string): Facts {
  if (text.length > 24000) return {};
  const block = /\bINSIGNAR_SETUP\b([\s\S]*?)\bEND_INSIGNAR\b/i.exec(text)?.[1];
  if (!block) return {};
  const fields: Facts = Object.create(null);
  for (const line of block.split(/[\r\n]/)) {
    if (line.length > 3200) continue;
    const match = line
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .match(
        /^\s*(?:\d+[.)]|[-*•>])?\s*[*"']*([a-z][a-z0-9_ -]{0,40}?)["'*]*\s*[:：=]\s*\**\s*(.*?)\s*$/i,
      );
    if (match)
      fields[
        match[1]!
          .trim()
          .toLowerCase()
          .replace(/[ -]+/g, '_')
          .replace(/([a-z])_(\d)/g, '$1$2')
      ] = match[2]!.replace(/^(['"])(.*)\1,?$/, '$2');
  }
  return checkFacts(fields).accepted;
}

export function pasteAnswer(text: string, previous: Facts) {
  const pasted = parseAnswer(text);
  return Object.keys(pasted).length
    ? { pasted, error: '' }
    : { pasted: previous, error: 'Couldn’t read that. Paste the full INSIGNAR_SETUP block.' };
}

export function websiteFacts(d?: SiteDrafts | null) {
  const facts: Facts = {};
  if (!d) return facts;
  if (d.company) facts.company = d.company;
  if (d.tagline) facts.one_line = d.tagline;
  if (d.proof) facts.proof = d.proof.replace(/\s*\n\s*/g, ' · ');
  const faq = d.faq?.split(/\n/).filter(Boolean) ?? [];
  const topics = [
    ...new Set([...(d.offers ?? []).map((o) => o.topic), ...(d.services?.split('\n') ?? [])]),
  ];
  for (const i of topicSlots) {
    const topic = topics[i - 1],
      offer = d.offers?.find((o) => o.topic === topic);
    if (topic) facts['topic' + i] = topic;
    if (offer)
      Object.assign(facts, {
        ['headline' + i]: offer.headline,
        ['price' + i]: offer.price,
        ['example_link' + i]: offer.example,
      });
    if (slots.includes(i) && faq[i * 2 - 1])
      Object.assign(facts, { ['question' + i]: faq[i * 2 - 2], ['answer' + i]: faq[i * 2 - 1] });
  }
  return validate(facts, reviewLimits).accepted;
}

export function mergeDrafts(saved: Facts, site: Facts, ai: Facts, typed: Facts) {
  const values: Facts = {},
    source: Facts = {};
  for (const [data, label] of [
    [site, 'Website'],
    [ai, 'Your AI'],
    [saved, ''],
    [typed, ''],
  ] as const)
    for (const [key, value] of Object.entries(data)) {
      if (!value && data !== typed) continue;
      values[key] = value;
      source[key] = label;
    }
  return { values, source };
}
// Done accepts visible values, including intentional clears, but leaves unused slots open.
export function reviewEdits(accepted: Facts, initial: Facts) {
  return Object.fromEntries(
    Object.entries(accepted).filter(([key, value]) => value || initial[key]),
  );
}

type DraftFacts = { ai: Facts; website: Facts };

export function reviewFacts(saved: Facts, latest: DraftFacts, state: Progress) {
  const { boxUrl, boxContact, typed, pasted } = state;
  const edits = {
    ...(boxUrl ? { website: boxUrl } : {}),
    ...(boxContact ? { contact: boxContact } : {}),
    ...typed,
  };
  const merge = (draft: DraftFacts) =>
    mergeDrafts(saved, draft.website, { ...draft.ai, ...pasted }, edits);
  const shown = state.screen === 'review' && state.shown;
  const visible = merge(shown || latest);
  const next = shown && merge(latest).values;
  const changed =
    !!next &&
    [...Object.keys(next), ...Object.keys(visible.values)].some(
      (key) => next[key] !== visible.values[key],
    );
  return { ...visible, changed };
}

export type Progress = {
  shown?: DraftFacts;
  screen: 'start' | 'ai' | 'building' | 'review';
  typed: Facts;
  input: string;
  pasted: Facts;
  answer: string;
  photo?: string;
  site?: string;
  boxUrl?: string;
  boxContact?: string;
  off?: number[];
  paste?: boolean;
};
export function resume(raw: string | null): Progress | null {
  try {
    const data = JSON.parse(raw ?? 'null');
    if (
      !data ||
      !['start', 'ai', 'building', 'review'].includes(data.screen) ||
      !data.typed ||
      typeof data.typed !== 'object'
    )
      return null;
    return { input: '', answer: '', pasted: {}, ...data };
  } catch {
    return null;
  }
}
