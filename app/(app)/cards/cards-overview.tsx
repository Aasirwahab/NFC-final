'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { CardCodeLookup } from '@/components/card-code-lookup';
import { ShowQr } from '@/components/show-qr';
import { TapGuide } from '@/components/tap-guide';
import { Button } from '@/components/ui/button';
import { printedCode } from '@/lib/cards/issue-batch';
import { leadLabel } from '@/lib/domain/lead-label';
import { normaliseCode } from '@/lib/domain/codes';
import { apiSend } from '@/lib/http/client';
import styles from '../signal.module.css';

type Batch = { id: string; label: string | null; size: number; created_at: string };
type Card = {
  code: string;
  status: string;
  verified: boolean;
  session: { id: string; prospect_name: string | null; prospect_company?: string | null } | null;
};

export function CardsOverview({ batches, cards }: { batches: Batch[]; cards: Card[] }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const guide = useRef<HTMLDetailsElement>(null);
  const submitting = useRef(false);
  const focusAfterSubmit = useRef<HTMLAnchorElement | HTMLButtonElement | null>(null);
  const dialogId = useId();
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    card: Card;
    trigger: HTMLButtonElement;
    link: HTMLAnchorElement | null;
  } | null>(null);
  const [disabledCards, setDisabledCards] = useState<string[]>([]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const current = cards.map((card) =>
    disabledCards.includes(card.code) ? { ...card, status: 'voided' } : card,
  );
  const query = normaliseCode(search);
  const matches = current.filter(({ code }) => code.includes(query));

  useEffect(() => {
    if (confirmation) {
      if (dialog.current && !dialog.current.open) dialog.current.showModal();
    } else {
      focusAfterSubmit.current?.focus();
      focusAfterSubmit.current = null;
    }
  }, [confirmation]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    function openGuide() {
      if (window.location.hash === '#tap-guide' && guide.current) {
        guide.current.open = true;
        guide.current.scrollIntoView({ block: 'start' });
      }
    }
    openGuide();
    window.addEventListener('hashchange', openGuide);
    return () => window.removeEventListener('hashchange', openGuide);
  }, []);

  function cancelMarkLost() {
    if (submitting.current) return;
    dialog.current?.close();
    confirmation?.trigger.focus();
    setConfirmation(null);
  }

  async function markLost() {
    if (!confirmation || submitting.current || !dialog.current?.open) return;
    submitting.current = true;
    const { card, trigger, link } = confirmation;
    const code = printedCode(card.code);
    let succeeded = false;
    setBusy(true);
    setMessage(null);
    try {
      if (card.session) {
        await apiSend(`/api/sessions/${card.session.id}/void`, 'POST');
      } else {
        await apiSend('/api/cards/lost', 'POST', { code: card.code });
      }
      succeeded = true;
      setDisabledCards((codes) => [...codes, card.code]);
      setMessage({
        ok: true,
        text: `Card ${code} disabled — taps will show your public profile only.`,
      });
    } catch {
      setMessage({
        ok: false,
        text: `Could not mark card ${code} lost. Check its updated status and try again.`,
      });
    } finally {
      dialog.current?.close();
      focusAfterSubmit.current = succeeded ? link : trigger;
      setConfirmation(null);
      setBusy(false);
      submitting.current = false;
    }
    router.refresh();
  }

  const confirmedName = confirmation?.card.session?.prospect_name?.trim();
  const inStock = current.filter((card) => card.status === 'available' && card.verified).length;
  const handedOut = current.filter((card) => card.status === 'assigned').length;
  const lostCount = current.filter((card) => card.status === 'voided').length;

  return (
    <>
      {inStock + handedOut + lostCount > 0 ? (
        <dl
          className={`${styles.workCard} ${styles.workStats} ${styles.cardNumbers}`}
          aria-label="Card stock"
        >
          {(
            [
              ['In stock', inStock],
              ['Assigned', handedOut],
              ['Lost', lostCount],
            ] as const
          ).map(([label, count]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{count}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      <section className={styles.cardsList} aria-label="Your cards">
        {cards.length > 0 ? (
          <input
            type="search"
            className={styles.leadSearch}
            aria-label="Search cards by code"
            placeholder="Search by card code"
            autoComplete="off"
            spellCheck={false}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setMessage(null);
            }}
          />
        ) : (
          <p>No cards have been issued to you yet.</p>
        )}
        <div role="status" className={message ? (message.ok ? 'text-ok' : 'text-crit') : 'sr-only'}>
          {message?.text ??
            (query ? `${matches.length} ${matches.length === 1 ? 'card' : 'cards'} found.` : null)}
        </div>
        {query && matches.length === 0 ? <p>No cards match this code.</p> : null}
        <ul className={styles.workCard}>
          {matches.map((card) => {
            const code = printedCode(card.code);
            const lost = card.status === 'voided';
            const assigned = card.status === 'assigned';
            const leadUnavailable = assigned && !card.session;
            const unavailableId = `${dialogId}-unavailable-${card.code}`;
            return (
              <li key={card.code} className={styles.cardWorkRow}>
                <div className="min-w-0 flex-[1_1_8rem]">
                  <Link
                    href={
                      assigned && card.session
                        ? `/sessions/${card.session.id}/edit?tab=details`
                        : `/c/${card.code}`
                    }
                    prefetch={false}
                    className={`${styles.cardControl} font-semibold`}
                  >
                    <span>
                      {code}
                      {assigned ? (
                        <small
                          id={leadUnavailable ? unavailableId : undefined}
                          data-status={leadUnavailable ? undefined : 'Live'}
                        >
                          {card.session ? (
                            <>
                              Assigned to <bdi>{leadLabel(card.session)}</bdi>
                            </>
                          ) : (
                            'Lead unavailable'
                          )}
                        </small>
                      ) : (
                        <small>
                          {lost ? 'Lost' : card.verified ? 'In stock' : 'Awaiting verification'}
                        </small>
                      )}
                    </span>
                    <ChevronRight size={16} aria-hidden="true" />
                  </Link>
                </div>
                <div className={styles.cardRowActions}>
                  {!lost ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className={styles.cardControl}
                      aria-label={`Mark lost: card ${code}`}
                      aria-describedby={leadUnavailable ? unavailableId : undefined}
                      disabled={busy || leadUnavailable}
                      onClick={({ currentTarget: trigger }) =>
                        setConfirmation({
                          card,
                          trigger,
                          link: trigger.closest('li')?.querySelector('a') ?? null,
                        })
                      }
                    >
                      Mark lost
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {confirmation ? (
        <dialog
          ref={dialog}
          aria-labelledby={`${dialogId}-title`}
          aria-describedby={`${dialogId}-description`}
          className={styles.dialog}
          onCancel={(event) => {
            event.preventDefault();
            cancelMarkLost();
          }}
          onClose={(event) => {
            if (!submitting.current && !event.currentTarget.open) setConfirmation(null);
          }}
        >
          <h2 id={`${dialogId}-title`} className="text-xl font-semibold">
            Mark card {printedCode(confirmation.card.code)}
            {confirmedName ? `, given to ${confirmedName},` : ''} as lost?
          </h2>
          <p id={`${dialogId}-description`} className="my-3">
            This permanently retires the card.{' '}
            {confirmation.card.session ? 'The linked contact will leave your active leads. ' : ''}
            Taps will show your public profile only.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              className="min-h-12"
              disabled={busy}
              onClick={cancelMarkLost}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              className="min-h-12"
              disabled={busy}
              onClick={markLost}
            >
              {busy ? 'Saving…' : 'Mark lost'}
            </Button>
          </div>
        </dialog>
      ) : null}

      <details ref={guide} className={styles.folded}>
        <summary>Tap guide</summary>
        <div className={styles.foldedBody}>
          <TapGuide />
        </div>
      </details>

      <details className={styles.folded}>
        <summary>More</summary>
        <div className={styles.foldedBody}>
          <p className={styles.label}>{current.length} cards issued</p>
          <CardCodeLookup className="w-full" />
          <ShowQr label="My QR" variant="secondary" />
          {handedOut > 0 ? (
            <p className="text-ink-2 text-sm">
              To return an unused card to stock, open the person, choose Details, then Put this card
              back in stock.
            </p>
          ) : null}
          {batches.length ? (
            <details className={styles.folded}>
              <summary>Issued to you · {batches.length}</summary>
              <ul className={styles.foldedBody}>
                {batches.map((batch) => (
                  <li key={batch.id} className={styles.workRow}>
                    <span>
                      {batch.label || 'Card batch'}
                      <small>
                        {batch.size} cards ·{' '}
                        {new Date(batch.created_at).toLocaleDateString('en-GB', {
                          timeZone: 'UTC',
                        })}
                      </small>
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      </details>
    </>
  );
}
