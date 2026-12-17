'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { apiSend } from '@/lib/http/client';
import { tabHref } from '@/lib/domain/lead-tabs';
import signal from '../../../signal.module.css';

/** The edit screen's Details tab, opened at the website field. */
export const websiteFieldHref = (sessionId: string) => `${tabHref(sessionId, 'details')}#website`;

/**
 * "Is this their website?" (2026-09-25 review).
 *
 * Shown when the pipeline GUESSED the prospect's site from the company name, or
 * found none at all (domain null) — then it asks for the website instead.
 * A common name matches many companies, so the guessed site's facts are held
 * back from the page until the rep says yes. Ignoring this is safe: the pitch
 * stays written from the conversation alone.
 */
export function WebsiteCheck({ sessionId, domain }: { sessionId: string; domain: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    if (!domain) return;
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/sessions/${sessionId}/website`, 'POST', { website: domain });
      setDone(true);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <p className="bg-surface border-line text-ink-2 mt-5 rounded-2xl border p-4 text-[14px]">
        Thanks. Rewriting the pitch with what {domain} says. This takes about a minute.
      </p>
    );
  }

  if (!domain) {
    // Nothing to research: no work email, no website, no site that names the
    // company. The pitch is already written from the problem they raised; a
    // website turns it into a researched one.
    return (
      <div className="bg-surface border-line mt-5 rounded-2xl border p-4">
        <p className="text-ink text-[15px] font-semibold">No website found</p>
        <p className="text-ink-2 mt-1 text-[13px] leading-snug">
          The pitch uses the problem they raised.
        </p>
        <Link
          href={websiteFieldHref(sessionId)}
          className={`${signal.rowLink} border-line -mx-4 mt-3 -mb-4 border-t`}
        >
          <span>Add website</span>
          <ChevronRight size={16} aria-hidden="true" />
        </Link>
      </div>
    );
  }

  return (
    <div className="bg-warn-bg border-line mt-5 rounded-2xl border p-4">
      <p className="text-ink text-[15px] font-semibold">Is {domain} their website?</p>
      <p className="text-ink-2 mt-1 text-[13px] leading-snug">
        We guessed it from the company name. Until you confirm, the pitch leaves out anything from
        that site, in case it&rsquo;s a different company with the same name.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" onClick={confirm} disabled={busy}>
          {busy ? 'Saving…' : 'Yes, use it'}
        </Button>
        <Link
          href={websiteFieldHref(sessionId)}
          className="text-ink-2 hover:text-ink self-center text-[14px] underline underline-offset-2"
        >
          No, enter their site
        </Link>
      </div>
      {error ? <p className="text-warn mt-2 text-[13px]">{error}</p> : null}
    </div>
  );
}
