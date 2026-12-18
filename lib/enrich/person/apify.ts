import { callFixedApi } from '@/lib/http/fixed-api';
import { canonicalProfileUrl } from './match';
import { alert } from '@/lib/alert';
import type { FetchedProfile, FetchResult, PersonProvider, Role } from './types';

/**
 * Apify actor behind the profile lookup. Never called in tests (fetch is mocked).
 *
 * Checked on apify.com 2026-12-13 (store pages only; LinkedIn itself is never loaded):
 *   actor     harvestapi/linkedin-profile-scraper
 *             https://apify.com/harvestapi/linkedin-profile-scraper
 *   cookies   none, no LinkedIn login
 *   price     "from $3.20 / 1,000 profile details"; the README says $4 per 1,000 for
 *             "Profile details" without email search ($10 per 1,000 with it). No per-run fee.
 *   input     `profileScraperMode` (string), and one of `urls`, `publicIdentifiers`,
 *             `profileIds`, `queries` (arrays). We send `urls` and the no-email mode.
 *   output    firstName, lastName, headline, location.{linkedinText, parsed.country},
 *             currentPosition[].companyName, experience[].{position, companyName,
 *             endDate.text} ("Present" for a current role).
 *           photo (string https URL, e.g. media.licdn.com/.../profile-displayphoto-...),
 *           seen in the sample output on the actor page and its /api page (2026-12-14).
 * UNVERIFIED: the exact enum text of `profileScraperMode` (the store page only shows it
 * as an example label), and the output shape beyond the sample on that page. Parsing is
 * tolerant: every field is optional and a missing one is simply left out.
 *
 * TODO(T-068 launch): Apify is allowed for demos only (owner decision 2026-12-13); list the
 * provider on /privacy or switch before a non-demo rollout.
 */
export const DEFAULT_ACTOR = 'harvestapi/linkedin-profile-scraper';
export const PROFILE_MODE = 'Profile details no email ($4 per 1k)';
/** Published price, per profile, used only to estimate cost. */
export const COST_PER_PROFILE_USD = 0.004;
export const APIFY_TIMEOUT_MS = 60_000;
/** The actor's own run limit, a little under ours so Apify stops first. */
const RUN_TIMEOUT_S = 55;
const ALERT_STATUSES = new Set([401, 402, 403, 429]);
const OUTAGE_STREAK = 3;
const ALERT_THROTTLE_MS = 3_600_000;
let outageStreak = 0;
const lastAlert = new Map<string, number>();

/** Test hook: clear the process-local alert throttle and failure streak. */
export function resetApifyAlerts(): void {
  outageStreak = 0;
  lastAlert.clear();
}

function alertOnce(reason: string, status: number | null): void {
  const key = status ? `http_${status}` : reason;
  const now = Date.now();
  if (now - (lastAlert.get(key) ?? -Infinity) < ALERT_THROTTLE_MS) return;
  lastAlert.set(key, now);
  alert('apify_unavailable', { status, reason: status ? key : reason });
}

function recordFailure(error: unknown): void {
  const status = (error as { status?: number }).status ?? null;
  const reason = (error as { reason?: string }).reason ?? 'unknown';
  if (status !== null && ALERT_STATUSES.has(status)) {
    outageStreak = 0;
    alertOnce(`http_${status}`, status);
    return;
  }
  if (reason === 'timeout' || reason === 'network') {
    outageStreak += 1;
    if (outageStreak >= OUTAGE_STREAK) alertOnce(reason, status);
    return;
  }
  outageStreak = 0;
}

const clean = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  // Public text goes into a prompt later: drop control characters, collapse whitespace, cap it.
  const text = value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.slice(0, max) : null;
};

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * The actor documents `photo` as a URL. Also accept nested URL shapes. The other
 * names are a guess in case the output changes; they may also come as an object
 * (`{ url }`, `{ displayImageUrl }`, `{ sizes: [...] }`) or an array of sizes.
 */
const PHOTO_KEYS = [
  'photo',
  'profilePicture',
  'profilePictureUrl',
  'profilePicHighQuality',
  'profilePic',
  'pictureUrl',
  'avatar',
];
const URL_KEYS = ['url', 'originalImageUrl', 'displayImageUrl', 'src'];
const SIZE_KEYS = ['sizes', 'artifacts', 'images'];

/** LinkedIn's member-photo CDN only. static.licdn.com serves the grey default avatar, not the person. */
export const TRUSTED_PHOTO_HOST = /^media(-exp\d+)?\.licdn\.com$/i;
/** Paths on the same CDN that are not the member's face: banners and company or school logos. */
const NOT_A_FACE = /displaybackgroundimage|company-logo|school-logo|ghost/i;

/** An https URL on the trusted host, at most 2,000 chars, no credentials or port, else null. */
export function trustedPhotoUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url || url.length > 2000 || /\s/.test(url) || !url.startsWith('https://')) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    if (!TRUSTED_PHOTO_HOST.test(u.hostname)) return null;
    if (NOT_A_FACE.test(u.pathname)) return null;
    return url;
  } catch {
    return null;
  }
}

/** One candidate from a string, `{ url }`-style object, or a list of sizes (largest width wins). */
function photoCandidate(value: unknown, depth = 0): string | null {
  if (typeof value === 'string') return trustedPhotoUrl(value);
  // object -> sizes array -> size object is the deepest shape we follow.
  if (depth > 2) return null;
  if (Array.isArray(value)) {
    const sized = value
      .slice(0, 20)
      .map((v) => ({ url: photoCandidate(v, depth + 1), width: Number(obj(v).width) || 0 }))
      .filter((c): c is { url: string; width: number } => c.url !== null)
      .sort((a, b) => b.width - a.width);
    return sized[0]?.url ?? null;
  }
  const o = obj(value);
  for (const key of SIZE_KEYS) {
    const fromSizes = Array.isArray(o[key]) ? photoCandidate(o[key], depth + 1) : null;
    if (fromSizes) return fromSizes;
  }
  for (const key of URL_KEYS) {
    const direct = trustedPhotoUrl(o[key]);
    if (direct) return direct;
  }
  return null;
}

/** The member's photo URL, else null. Shown to the rep only. */
function photoFrom(item: Record<string, unknown>): string | null {
  for (const key of PHOTO_KEYS) {
    const v = item[key];
    const url = photoCandidate(v);
    if (url) return url;
  }
  return null;
}

/** The `/in/<slug>` of a LinkedIn profile link, lower-cased and decoded, else null. */
export function profileSlug(link: unknown): string | null {
  if (typeof link !== 'string') return null;
  try {
    const u = new URL(link.trim());
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/in\/([^/]+)/i);
    return m?.[1] ? decodeURIComponent(m[1]).toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Identity check for the photo: when the actor reports which profile it scraped and that is
 * not the link we asked for, the face may be someone else's. Drop the photo, keep the rest
 * (the name match downstream still decides about the text facts).
 */
export function keepPhotoFor(profile: FetchedProfile, requestedUrl: string): FetchedProfile {
  if (!profile.photoUrl) return profile;
  const asked = profileSlug(requestedUrl);
  const got = profileSlug(profile.profileUrl);
  const mismatch = asked !== null && got !== null && asked !== got;
  if (!mismatch && profile.name) return profile;
  const rest: FetchedProfile = { ...profile };
  delete rest.photoUrl;
  return rest;
}

/** Turns one dataset item into the facts we keep. Null when it has nothing usable. */
export function parseApifyItem(raw: unknown): FetchedProfile | null {
  const item = obj(raw);
  if (typeof item.error === 'string' || Object.keys(item).length === 0) return null;

  const name =
    clean([item.firstName, item.lastName].filter((p) => typeof p === 'string').join(' '), 200) ??
    clean(item.fullName ?? item.name, 200);
  const headline = clean(item.headline, 220);

  const roles: (Role & { current: boolean })[] = list(item.experience)
    .map((e) => {
      const x = obj(e);
      return {
        title: clean(x.position ?? x.title, 120),
        company: clean(x.companyName ?? x.company, 120),
        current: clean(obj(x.endDate).text, 20)?.toLowerCase() === 'present' || !x.endDate,
      };
    })
    .filter((r) => r.title || r.company);

  const current = roles.find((r) => r.current);
  const firstCompany = clean(obj(list(item.currentPosition)[0]).companyName, 120);
  const location = obj(item.location);
  const country =
    clean(obj(location.parsed).country, 80) ??
    clean(
      String(location.linkedinText ?? '')
        .split(',')
        .pop(),
      80,
    );

  const facts: FetchedProfile = {
    name,
    title: current?.title ?? null,
    company: firstCompany ?? current?.company ?? null,
    headline,
    roles: roles.slice(0, 3).map(({ title, company }) => ({ title, company })),
    country,
  };
  const profileUrl = clean(item.linkedinUrl ?? item.profileUrl ?? item.url, 2000);
  if (profileUrl) facts.profileUrl = profileUrl;
  const photoUrl = photoFrom(item);
  if (photoUrl) facts.photoUrl = photoUrl;
  return facts.name || facts.title || facts.company || facts.headline ? facts : null;
}

export const BACKUP_ACTORS = [
  'datadoping/linkedin-profile-scraper',
  'apimaestro/linkedin-profile-detail',
] as const;

export function backupProviders(token: string, primary = DEFAULT_ACTOR) {
  return BACKUP_ACTORS.filter((actor) => actor !== primary.replace('~', '/')).map((actor) =>
    createApifyProvider({ token, actor }),
  );
}

// Normalize only public fields. No email search, cookies, phone numbers or raw payloads.
function parseBackup(raw: unknown, url: string) {
  const row = obj(raw);
  if (row.error || row.success === false) return null;
  const data = { ...row, ...obj(row.data) };
  const info = { ...data, ...obj(data.basic_info) };
  const identifier = clean(info.public_identifier ?? info.publicIdentifier, 200);
  const returned =
    clean(
      info.profile_url ?? info.linkedin_url ?? info.linkedinUrl ?? info.profileUrl ?? info.url,
      2000,
    ) ?? (identifier ? 'https://www.linkedin.com/in/' + identifier : null);
  if (!returned || canonicalProfileUrl(returned) !== canonicalProfileUrl(url)) return null;
  if (identifier && profileSlug(url) !== identifier.toLowerCase()) return null;
  const company = clean(info.current_company_name ?? info.current_company ?? info.companyName, 120);
  return parseApifyItem({
    firstName: info.first_name ?? info.firstName,
    lastName: info.last_name ?? info.lastName,
    fullName: info.fullname ?? info.full_name ?? info.fullName ?? info.name,
    headline: info.headline,
    profileUrl: returned,
    currentPosition: company ? [{ companyName: company }] : [],
    photo:
      info.profile_picture_url ??
      info.profile_picture ??
      info.profile_photo ??
      info.profilePicture ??
      info.photo,
    profilePictureUrl: info.profilePictureUrl,
    profilePic: info.profilePic,
  });
}

export type ApifyConfig = { token: string; actor?: string };

export function createApifyProvider(config: ApifyConfig): PersonProvider {
  const actor = (config.actor ?? DEFAULT_ACTOR).replace('/', '~');
  const datadoping = actor === BACKUP_ACTORS[0].replace('/', '~');
  const maestro = actor === BACKUP_ACTORS[1].replace('/', '~');
  return {
    name: 'apify',
    async fetchProfile(url): Promise<FetchResult> {
      const started = Date.now();
      // Throws FixedApiError (timeout, network, status). The caller decides about a retry.
      let items: unknown;
      try {
        items = await callFixedApi({
          url: `https://api.apify.com/v2/acts/${encodeURIComponent(actor)}/run-sync-get-dataset-items?timeout=${RUN_TIMEOUT_S}`,
          method: 'POST',
          headers: { authorization: `Bearer ${config.token}` },
          body: datadoping
            ? { profiles: [url], isEmailRequired: false }
            : maestro
              ? { username: url, includeEmail: false }
              : { urls: [url], profileScraperMode: PROFILE_MODE },
          timeoutMs: APIFY_TIMEOUT_MS,
        });
      } catch (error) {
        recordFailure(error);
        throw error;
      }
      outageStreak = 0;
      const row = list(items)[0];
      const parsed = datadoping || maestro ? parseBackup(row, url) : parseApifyItem(row);
      const profile = parsed ? keepPhotoFor(parsed, url) : null;
      return {
        profile,
        costUsd: row ? (maestro ? 0.005 : COST_PER_PROFILE_USD) : 0,
        latencyMs: Date.now() - started,
      };
    },
  };
}
