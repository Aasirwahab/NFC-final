/**
 * The one LinkedIn profile parser. PURE: the prospect page, the rep's lead form, the prospect's
 * contact request and Save contact (the vCard) all go through it, so a link that is acceptable
 * in one place is acceptable, and written the same way, in all of them.
 *
 * Accepted: https, no credentials, no custom port, one /in/<slug> path segment with an optional
 * trailing slash. The query and fragment are dropped. The result is always
 * https://www.linkedin.com/in/<slug>. Company pages, /redir/redirect, deeper paths and
 * look-alike hosts are refused. Matches the CHECK on prospect_requests.contact_value.
 */
export const LINKEDIN_SLUG_MAX = 100;

function parseProfile(url: string | null, subdomains: boolean): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname;
    const hostOk =
      host === 'linkedin.com' ||
      host === 'www.linkedin.com' ||
      (subdomains && host.endsWith('.linkedin.com'));
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port ||
      !hostOk
    )
      return null;
    const slug = /^\/in\/([^/]+)\/?$/i.exec(parsed.pathname)?.[1];
    if (!slug || slug.length > LINKEDIN_SLUG_MAX) return null;
    return `https://www.linkedin.com/in/${slug}`;
  } catch {
    return null;
  }
}

/** The rep's own profile: linkedin.com or www.linkedin.com only. */
export const linkedinHref = (url: string | null) => parseProfile(url, false);

/** A prospect's profile: any linkedin.com subdomain (uk., de.), written back as www. */
export const linkedinProfileHref = (url: string | null) => parseProfile(url, true);
