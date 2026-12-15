'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiSend } from '@/lib/http/client';
import type { Research } from '@/lib/enrich/research';
import type { SiteCandidate, SiteLookup } from '@/lib/lookup/company';
import { tabHref } from '@/lib/domain/lead-tabs';

export function pitchBadge(count: number | undefined, edited: boolean): string | null {
  if (edited || typeof count !== 'number') return null;
  return count
    ? `Personalised pitch, ${count} ${count === 1 ? 'fact' : 'facts'} from their site`
    : 'Pitch from your note only';
}

export function ResearchCard({
  sessionId,
  company,
  website,
  research,
  writing,
  edited,
}: {
  sessionId: string;
  company: string | null;
  website: string | null;
  research: Partial<Research> | null;
  writing: boolean;
  edited: boolean;
}) {
  const router = useRouter();
  const [candidates, setCandidates] = useState<SiteCandidate[]>(research?.websiteCandidates ?? []);
  const [status, setStatus] = useState(research?.websiteSearchStatus);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function pick(domain: string) {
    setBusy(true);
    setMessage('');
    try {
      await apiSend(`/api/sessions/${sessionId}/website`, 'POST', { website: domain });
      setMessage(`Confirmed ${domain}. Rewriting the pitch now.`);
      setCandidates([]);
      router.refresh();
    } catch {
      setMessage('Could not confirm the website. Try again.');
    } finally {
      setBusy(false);
    }
  }
  async function retry() {
    if (!company) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await apiSend<SiteLookup>('/api/lookup/company', 'POST', {
        name: company,
        retry: true,
      });
      setCandidates(result.candidates.slice(0, 3));
      setStatus(result.candidates.length ? 'found' : 'empty');
    } catch {
      setStatus('unavailable');
    } finally {
      setBusy(false);
    }
  }
  const count = research?.pitchFactCount;
  const badge = pitchBadge(count, edited);
  const extraction = research?.extraction;
  return (
    <section aria-label="Research" className="border-line bg-surface my-4 rounded-xl border p-4">
      <h2 className="text-ink font-semibold">Research</h2>
      {!website && company && (
        <>
          <p className="text-ink-2 mt-2 text-sm">
            {busy || (writing && !status)
              ? 'Searching for their website…'
              : candidates.length
                ? 'Is this them? We only use a site you pick.'
                : status === 'unavailable'
                  ? 'Search is unavailable. Try again or type their site.'
                  : status === 'empty'
                    ? 'We found no site. The pitch uses what you wrote.'
                    : 'No website confirmed yet.'}
          </p>
          {candidates.map((candidate) => (
            <button
              type="button"
              key={candidate.domain}
              disabled={busy}
              onClick={() => pick(candidate.domain)}
              className="border-line text-ink mt-2 flex min-h-11 w-full flex-col items-start rounded-lg border p-3 text-left text-sm"
            >
              <strong>{candidate.title || candidate.domain}</strong>
              <span className="text-ink-2">
                {candidate.domain}
                {candidate.snippet ? ` · ${candidate.snippet}` : ''}
              </span>
              <span className="mt-1 font-medium">This one</span>
            </button>
          ))}
          <div className="mt-2 flex flex-wrap gap-3">
            <Link
              href={`${tabHref(sessionId, 'details')}#website`}
              onClick={() => {
                const field = document.getElementById('website');
                const details = field?.closest('details');
                if (details) details.open = true;
              }}
              className="text-ink-2 inline-flex min-h-11 items-center text-sm underline"
            >
              None of these, type the site
            </Link>
            <button
              type="button"
              disabled={busy}
              onClick={retry}
              className="text-ink-2 min-h-11 text-sm underline"
            >
              Search again
            </button>
          </div>
        </>
      )}
      {website && <p className="text-ink-2 mt-2 text-sm">Confirmed site: {website}</p>}
      {message && (
        <p role="status" className="text-ink-2 mt-2 text-sm">
          {message}
        </p>
      )}
      {badge && <p className="text-ink mt-3 text-sm font-semibold">{badge}</p>}
      {extraction && extraction.kept === 0 && (
        <p className="text-ink-2 mt-1 text-sm">
          {extraction.status === 'no_site'
            ? 'No site was available to read.'
            : extraction.status === 'fetch_failed'
              ? 'We could not read the site.'
              : 'The site had no usable facts.'}
        </p>
      )}
    </section>
  );
}
