'use client';

import { useEffect, useState } from 'react';
import { apiGet, apiSend } from '@/lib/http/client';
import { foundEmailDraft, type FinderSuggestion } from '@/lib/enrich/email/review';
import s from './session.module.css';

export function FoundEmail({ id }: { id: string }) {
  const path = '/api/sessions/' + id + '/email-finder';
  const [suggestion, setSuggestion] = useState<FinderSuggestion | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [company, setCompany] = useState(false);
  useEffect(() => {
    let open = true;
    let wait: ReturnType<typeof setTimeout>;
    let emptyReads = 0;
    async function check() {
      try {
        const { suggestion: next } = await apiGet<{ suggestion: FinderSuggestion | null }>(path);
        if (!open) return;
        setSuggestion(next);
        if (next?.status === 'looking' || (!next && ++emptyReads <= 3))
          wait = setTimeout(check, 4000);
      } catch {
        // Lookup availability never gets in the way of using the lead.
      }
    }
    void check();
    return () => {
      open = false;
      clearTimeout(wait);
    };
  }, [path]);

  async function review(use: boolean) {
    if (!suggestion || !('jobId' in suggestion) || pending) return;
    setPending(true);
    setError('');
    try {
      await apiSend(path, 'POST', { jobId: suggestion.jobId, use });
      setSuggestion(use ? { ...suggestion, status: 'accepted' } : null);
    } catch {
      setError('Could not update. Try again.');
    } finally {
      setPending(false);
    }
  }

  async function openDraft() {
    if (!company || suggestion?.status !== 'accepted' || pending) return;
    setPending(true);
    setError('');
    try {
      const { suggestion: current } = await apiGet<{ suggestion: FinderSuggestion | null }>(path);
      setSuggestion(current);
      if (current?.status === 'accepted' && current.jobId === suggestion.jobId) {
        window.location.href = foundEmailDraft(current.email);
      }
    } catch {
      setError('Could not check the address. Try again.');
    } finally {
      setPending(false);
    }
  }

  if (!suggestion) return null;
  if (suggestion.status === 'looking') return <p role="status">Looking for a work email…</p>;
  if (suggestion.status === 'unavailable')
    return <p role="status">Work email lookup unavailable</p>;
  if (!('email' in suggestion)) return <p role="status">None found</p>;
  return (
    <div className="grid min-w-0 gap-2">
      <p role="status" className="wrap-anywhere">
        <strong>Found:</strong> <bdi>{suggestion.email}</bdi>
      </p>
      {suggestion.status === 'accepted' && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={company} onChange={(e) => setCompany(e.target.checked)} />
          They work for an incorporated business.
        </label>
      )}
      <div className={s.row}>
        {suggestion.status === 'found' ? (
          <button className={s.pill} disabled={pending} onClick={() => void review(true)}>
            Use
          </button>
        ) : company ? (
          <button className={s.pill} disabled={pending} onClick={() => void openDraft()}>
            Open email draft
          </button>
        ) : null}
        <button className={s.link} disabled={pending} onClick={() => void review(false)}>
          Not right
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
