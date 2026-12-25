'use client';

import { leadLabel } from '@/lib/domain/lead-label';

import { useState } from 'react';
import styles from '@/app/ui-slice.module.css';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import type { FollowupItem } from '@/lib/db/rep';
import { linkedinProfileHref } from '@/lib/domain/linkedin';
import { apiSend } from '@/lib/http/client';

/**
 * One no-tap follow-up draft (spec §19.3). Sent BY HAND: copy it, open LinkedIn or
 * email, then mark it sent. INSIGNAR never sends it and never tells the prospect
 * anything about whether they opened their card.
 */
export function FollowupCard({
  item,
  showName = true,
}: {
  item: FollowupItem;
  showName?: boolean;
}) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const who = leadLabel({
    prospect_name: item.prospectName,
    prospect_company: item.prospectCompany,
    linkedin_url: item.linkedinUrl,
  });

  async function copy() {
    try {
      await navigator.clipboard.writeText(item.text);
      setCopied(true);
    } catch {
      setError('Could not copy. Select the text and copy it instead.');
    }
  }

  async function markSent() {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/sessions/${item.sessionId}/followup/sent`, 'POST');
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save. Try again.');
      setBusy(false);
    }
  }

  return (
    <div className={styles.followup}>
      <div className="flex items-baseline justify-between gap-3">
        {showName ? (
          <p className="text-ink min-w-0 text-base font-semibold wrap-anywhere">
            <bdi>{who}</bdi>
          </p>
        ) : null}
        <span className="text-ink-3 max-w-[40%] shrink-0 font-mono text-[11px]">
          Card {item.sequence} · {item.colour}
        </span>
      </div>
      <p className="text-ink-2 mt-2 text-[14px] leading-snug whitespace-pre-line">{item.text}</p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
        {item.channel === 'linkedin' && linkedinProfileHref(item.linkedinUrl) ? (
          <a
            href={linkedinProfileHref(item.linkedinUrl)!}
            target="_blank"
            rel="noopener noreferrer"
            className="text-ink-2 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink text-[14px] underline underline-offset-2"
          >
            Open LinkedIn
          </a>
        ) : null}
        {item.channel === 'email' && item.prospectEmail ? (
          <a
            href={`mailto:${item.prospectEmail}`}
            className="text-ink-2 [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink text-[14px] underline underline-offset-2"
          >
            Open email
          </a>
        ) : null}
        <Button type="button" size="sm" onClick={markSent} disabled={busy} className="ml-auto">
          {busy ? 'Saving…' : 'Mark sent'}
        </Button>
      </div>
      {error ? <p className="text-warn mt-2 text-[13px]">{error}</p> : null}
    </div>
  );
}
