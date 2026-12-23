import { ArrowUpRight } from 'lucide-react';
import { serviceClient } from '@/lib/db/service';
import { personEnrichOn } from '@/lib/enrich/person/flag';
import { ProfilePending } from './profile-pending';
import { loadLeadFacts } from '@/lib/enrich/person/store';
import { RetryProfile } from './retry-profile';
import { canonicalProfileUrl, isSafeProfileUrl } from '@/lib/enrich/person/match';
import { LeadPhoto } from './lead-photo';
import { ConfirmAboutThem } from './confirm-about-them';
import { RemoveAboutThem } from './remove-about-them';
import { profileStateText } from '@/lib/enrich/person/state-text';

function AboutThemState({ text }: { text: string }) {
  return (
    <p role="status" className="text-ink-2 my-4 text-sm">
      {text}
    </p>
  );
}

/**
 * T-068: a few public professional facts about this lead, from their LinkedIn profile.
 * Rep page only; the prospect page never shows it. Renders nothing when there is nothing
 * matched. The caller has already proved the session belongs to the signed-in rep.
 */
export async function AboutThem({
  sessionId,
  linkedinUrl,
}: {
  sessionId: string;
  /** The lead's saved LinkedIn link: with one, a lookup that is off or found nothing says so. */
  linkedinUrl?: string | null;
}) {
  const found = await loadLeadFacts(sessionId);
  if (!found) {
    const hasLink = Boolean(linkedinUrl?.trim());
    if (!personEnrichOn()) {
      const off = hasLink ? profileStateText('off') : null;
      return off ? <AboutThemState text={off} /> : null;
    }
    const { data, error } = await serviceClient()
      .from('lead_profile')
      .select('status,url,removed_urls')
      .eq('session_id', sessionId)
      .maybeSingle();
    if (error) throw new Error(`lead profile status read failed: ${error.code}`);
    if (!hasLink) return null;
    const expected = canonicalProfileUrl(linkedinUrl);
    if (!expected || expected.length > 300 || !isSafeProfileUrl(expected))
      return <AboutThemState text="Save a LinkedIn profile link with /in/ to start a lookup." />;
    if (data?.removed_urls?.includes(expected)) return null;
    const status = data?.url === expected ? data.status : 'none';
    if (status === 'queued') return <ProfilePending />;
    if (status === 'done')
      return (
        <AboutThemState text="Check the saved name and link. No matching profile details are available." />
      );
    const text = profileStateText(status);
    return text ? (
      <>
        <AboutThemState text={text} />
        {['error', 'skipped', 'none'].includes(status) && (
          <RetryProfile
            key={expected + '-' + status}
            sessionId={sessionId}
            expected={expected}
            retry={status !== 'none'}
          />
        )}
      </>
    ) : null;
  }
  const { facts: f } = found;
  const role = (r: { title: string | null; company: string | null }) =>
    r.title && r.company ? `${r.title} at ${r.company}` : (r.title ?? r.company);
  const now = role({ title: f.title, company: f.company });
  const earlier = f.roles.map(role).filter((r): r is string => Boolean(r) && r !== now);
  const rows = [
    ['Now', now],
    ['Headline', f.headline],
    ['Before', earlier.join('; ') || null],
    ['Based in', f.country],
  ].filter((r): r is [string, string] => Boolean(r[1]));
  if (rows.length === 0 && !f.photoUrl) return null;

  return (
    <section aria-label="About them" className="border-line bg-surface my-4 rounded-xl border p-4">
      <div className="flex items-center gap-3">
        {f.photoUrl && (
          <LeadPhoto
            key={f.photoUrl}
            url={f.photoUrl}
            name={found.profileName?.trim() || 'this person'}
          />
        )}
        <h2 className="text-ink font-semibold">About them</h2>
      </div>
      {!found.usedForPitch && (
        <p className="text-ink-2 mt-1 text-sm">Not sure this is them. Not used for the pitch.</p>
      )}
      <dl className="mt-2 space-y-1 text-sm wrap-anywhere">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-ink-2 inline font-medium">{label}: </dt>
            <dd className="text-ink inline">{value}</dd>
          </div>
        ))}
      </dl>
      {isSafeProfileUrl(found.url) && (
        <a
          href={found.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-ink-2 -mb-1 inline-flex min-h-11 items-center text-sm underline underline-offset-2"
        >
          View on LinkedIn
          <ArrowUpRight size={16} aria-hidden="true" className="ml-1" />
        </a>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-ink-3 text-[13px]">
          From LinkedIn
          {found.fetchedAt ? ` · ${new Date(found.fetchedAt).toLocaleDateString('en-GB')}` : ''}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {!found.usedForPitch && <ConfirmAboutThem sessionId={sessionId} />}
          <RemoveAboutThem sessionId={sessionId} />
        </div>
      </div>
    </section>
  );
}
