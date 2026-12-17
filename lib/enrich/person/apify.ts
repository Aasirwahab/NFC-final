import { callFixedApi } from '@/lib/http/fixed-api';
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

/** The actor's field is `photo` (a string URL); the other names are a guess in case it changes. */
const PHOTO_KEYS = ['photo', 'profilePicture', 'profilePic', 'pictureUrl', 'avatar'];

/** An https URL of at most 2,000 chars, else null. Shown to the rep only. */
function photoFrom(item: Record<string, unknown>): string | null {
  for (const key of PHOTO_KEYS) {
    const v = item[key];
    if (typeof v !== 'string') continue;
    const url = v.trim();
    if (url.length <= 2000 && /^https:\/\/[^\s]+$/.test(url)) return url;
  }
  return null;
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

export type ApifyConfig = { token: string; actor?: string };

export function createApifyProvider(config: ApifyConfig): PersonProvider {
  const actor = (config.actor ?? DEFAULT_ACTOR).replace('/', '~');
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
          body: { urls: [url], profileScraperMode: PROFILE_MODE },
          timeoutMs: APIFY_TIMEOUT_MS,
        });
      } catch (error) {
        recordFailure(error);
        throw error;
      }
      outageStreak = 0;
      const profile = parseApifyItem(list(items)[0]);
      return {
        profile,
        costUsd: profile ? COST_PER_PROFILE_USD : 0,
        latencyMs: Date.now() - started,
      };
    },
  };
}
