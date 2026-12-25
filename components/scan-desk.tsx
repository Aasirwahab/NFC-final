'use client';

import { useId, useState } from 'react';
import { linkedinFromPaste } from '@/lib/capture/qr';

/**
 * What happened to the last attempt at finding their LinkedIn, as the parent saw it.
 * - idle: nothing tried yet, or the last attempt worked.
 * - scan_failed: the photo had no readable LinkedIn or contact QR.
 * - no_results: the LinkedIn search answered with no candidates.
 * - search_failed: the LinkedIn search errored or timed out.
 */
export type ScanDeskStatus = 'idle' | 'scan_failed' | 'no_results' | 'search_failed';

export const SCAN_DESK_TEXT: Record<Exclude<ScanDeskStatus, 'idle'>, string> = {
  scan_failed: 'No LinkedIn QR found in that photo.',
  no_results: 'No LinkedIn match found.',
  search_failed: 'The LinkedIn search did not answer.',
};

export const PASTE_INVALID_TEXT =
  'That is not a LinkedIn profile link. It should look like linkedin.com/in/their-name.';

/** "https://www.linkedin.com/in/sam-lee" -> "linkedin.com/in/sam-lee", for reading at a glance. */
export function shortProfile(url: string): string {
  return url.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
}

/**
 * Recovery for a LinkedIn scan or search that came back empty. Whatever the rep already
 * typed is kept (a failure never clears it), they can paste the profile link themselves, and
 * the profile is shown with its save status with a link they can open. It never takes or keeps a
 * photo, and never connects or opens anything on its own: the rep taps.
 */
export function LinkedInScanDesk({
  status,
  value,
  saved = false,
  notice,
  onConfirm,
  onRetryScan,
  onChange,
}: {
  status: ScanDeskStatus;
  /** The LinkedIn field as it stands (typed, pasted or scanned). */
  value: string;
  saved?: boolean;
  notice?: string;
  /** A valid profile link the rep chose: the parent stores it. */
  onConfirm: (url: string) => void;
  /** Offered after a failed scan; the parent opens its own camera input. */
  onRetryScan?: () => void;
  /** Lets the rep change the profile; the parent clears or edits its field. */
  onChange?: () => void;
}) {
  const inputId = useId();
  const errorId = useId();
  const profile = linkedinFromPaste(value);
  // The rep's draft starts from what they already typed and survives any failed attempt.
  const [draft, setDraft] = useState(profile ? '' : value);
  const [invalid, setInvalid] = useState(false);

  if (profile) {
    return (
      <div
        className="border-line bg-surface mt-2 rounded-xl border px-3.5 py-3 text-[13px]"
        role="status"
        data-scan-desk={saved ? 'saved' : 'local'}
      >
        <p className="text-ink-2 font-medium">
          {saved ? 'LinkedIn saved' : (notice ?? 'LinkedIn on this phone')}
        </p>
        <p className="text-ink mt-0.5 text-[15px] break-all">{shortProfile(profile)}</p>
        <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
          <a
            href={profile}
            target="_blank"
            rel="noopener noreferrer"
            className="text-ink-2 underline underline-offset-2"
          >
            Open profile to check
          </a>
          {onChange ? (
            <button
              type="button"
              onClick={onChange}
              className="text-ink-3 underline underline-offset-2"
            >
              Change
            </button>
          ) : null}
        </p>
      </div>
    );
  }

  if (status === 'idle') return null;

  function submit() {
    const url = linkedinFromPaste(draft);
    if (!url) {
      // Keep what they pasted so they can fix it, not retype it.
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onConfirm(url);
  }

  return (
    <div
      className="border-line mt-2 rounded-xl border px-3.5 py-3 text-[13px]"
      role="alert"
      data-scan-desk={status}
    >
      <p className="text-ink-2 font-medium">{SCAN_DESK_TEXT[status]}</p>
      <p className="text-ink-3 mt-0.5">
        Paste their LinkedIn link instead. Anything you typed is kept.
      </p>
      <label htmlFor={inputId} className="sr-only">
        Their LinkedIn profile link
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id={inputId}
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="linkedin.com/in/…"
          value={draft}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            if (invalid) setInvalid(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
          className="border-line bg-surface text-ink min-w-0 flex-1 rounded-lg border px-3 py-2 text-[15px]"
        />
        <button
          type="button"
          onClick={submit}
          disabled={!draft.trim()}
          className="border-line text-ink-2 shrink-0 rounded-lg border px-3 py-2 font-medium disabled:opacity-50"
        >
          Use link
        </button>
      </div>
      {invalid ? (
        <p id={errorId} className="text-ink-2 mt-1.5">
          {PASTE_INVALID_TEXT}
        </p>
      ) : null}
      {status === 'scan_failed' && onRetryScan ? (
        <button
          type="button"
          onClick={onRetryScan}
          className="text-ink-3 mt-1.5 underline underline-offset-2"
        >
          Scan again
        </button>
      ) : null}
    </div>
  );
}
