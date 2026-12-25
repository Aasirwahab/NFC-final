import { LEGACY_PAGE } from '@/lib/landing/page-switches';
import { ChevronLeft } from 'lucide-react';
import { ScreenHeader } from '../../../screen-header';
import { notFound } from 'next/navigation';
import { ProspectView } from '@/app/c/[code]/prospect-view';
import { previewForRep, shownPitch } from '@/lib/db/landing';
import { hasContact } from '@/lib/landing/capture';
import { ensureLeadPage } from '@/lib/db/lead-page';
import { firstEmailLinks } from '@/lib/followup/first-email';
import { env } from '@/lib/env';
import { CopyLeadPage } from './copy-lead-page';
import { getSessionForRep } from '@/lib/db/rep';
import { leadTitle } from '@/lib/rep/board';
import Link from 'next/link';
import { ConnectCard } from '../connect-card';
import { requireRep } from '@/lib/db/server';
import { serviceClient } from '@/lib/db/service';
import type { Research } from '@/lib/enrich/research';
import { CONVERSATION_REQUIRED, hasConversation } from '@/lib/domain/pitch';
import { heldForReview } from '@/lib/domain/render-state';
import { ApprovePitch } from './approve-pitch';
import { PitchTools } from './pitch-tools';
import { PitchWaiting } from './pitch-waiting';
import { isPitchWriting } from '../edit/pitch-refresh';
import { WebsiteCheck } from './website-check';
import { prospectFonts } from '@/app/c/[code]/fonts';
import { isUuid } from '@/lib/domain/ids';
import signal from '../../../signal.module.css';

export const metadata = { title: 'Preview', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';

/**
 * "Preview as the prospect" (spec §14.5).
 *
 * The rep's own tap shows the rep view (§8), so without this a rep never sees
 * what their prospect will see. The page below the tools is the REAL prospect
 * component, fed by the same loader as a real tap — the preview cannot drift
 * from the page.
 *
 * Nothing here records a view. A preview is not a tap (§10.4).
 */
export default async function PreviewPage({ params }: PageProps<'/sessions/[id]/preview'>) {
  const rep = await requireRep();
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const stored = await getSessionForRep(rep.userId, id);
  if (!stored || stored.status !== 'active') notFound();

  const code = await ensureLeadPage(rep.userId, id);
  const link = firstEmailLinks(env.NEXT_PUBLIC_APP_URL, code, null).page;
  const [resolved, contactKnown, { data: rating }] = await Promise.all([
    previewForRep(rep.userId, id, code),
    hasContact(id),
    stored.generated_pitch
      ? serviceClient()
          .from('pitch_ratings')
          .select('rating, reason')
          .eq('session_id', id)
          .eq('user_id', rep.userId)
          .eq('pitch', stored.generated_pitch)
          .maybeSingle()
      : { data: null },
  ]);
  const title = leadTitle(stored);
  const header = (
    <>
      <ScreenHeader
        back={{ href: '/dashboard', label: 'Today' }}
        title={
          <bdi dir="auto" className="wrap-anywhere">
            {title}
          </bdi>
        }
      />
      <Link
        className="flex w-fit items-center gap-1 underline"
        href={`/sessions/${id}/edit?tab=page`}
      >
        <ChevronLeft size={16} aria-hidden="true" /> Back to lead
      </Link>
    </>
  );

  if (!link && !stored.card_id) {
    const pitch = stored.rep_pitch || stored.generated_pitch || '';
    return (
      <div className="pb-4">
        {header}
        <ConnectCard id={id} title={title} label="Connect a card to share" />
        {LEGACY_PAGE &&
          (hasConversation(stored) ? (
            pitch || !isPitchWriting(stored.enrichment_status) ? (
              <>
                <h2 className="mt-5 text-lg font-semibold">Draft pitch</h2>
                {pitch ? <p className="mt-2 wrap-anywhere whitespace-pre-wrap">{pitch}</p> : null}
                <PitchTools
                  sessionId={id}
                  shownPitch={pitch}
                  edited={Boolean(stored.rep_pitch)}
                  safeNoteLive={false}
                  unapprovedSafeNoteRevision={null}
                  canRate={Boolean(stored.generated_pitch)}
                  rating={rating}
                  draft
                />
              </>
            ) : (
              <PitchWaiting status={stored.enrichment_status} />
            )
          ) : (
            <p className="mt-2">{CONVERSATION_REQUIRED}</p>
          ))}
        {resolved ? (
          <>
            <h2 className="mt-6 text-lg font-semibold">Page preview</h2>
            <p className="text-ink-3 mt-1">Connect a card when you are ready to share.</p>
            <div
              data-rep-preview
              className={`${prospectFonts} border-line shadow-lifted mt-3 overflow-hidden rounded-[28px] border`}
            >
              <ProspectView resolved={resolved} preview contactKnown={contactKnown} />
            </div>
          </>
        ) : null}
      </div>
    );
  }
  if (!resolved) notFound();

  const { session } = resolved;
  if (!link && !hasConversation(session)) {
    return (
      <div className="pb-4">
        {header}
        <p className="mt-2">{CONVERSATION_REQUIRED}</p>
      </div>
    );
  }

  // What is on the page right now — the starting point for an edit.
  const pitchOnPage = shownPitch(resolved);
  const hasTopic = hasConversation(session);
  const awaitingApproval =
    hasTopic && !session.rep_pitch && heldForReview(resolved.rep.reviewBeforeLive, session);
  const safeNoteLive = LEGACY_PAGE && resolved.view.state === 'failed' && !awaitingApproval;

  const research = (stored?.research ?? null) as Partial<Research> | null;
  const guessedSite =
    research?.domainSource === 'guess' && typeof research.domain === 'string'
      ? research.domain
      : null;
  // Enrichment ran and found no site to research at all.
  const noSite = research !== null && !research.domain;

  const who = session.prospect_name?.trim().split(/\s+/)[0] ?? 'your prospect';

  return (
    <div className="pb-4">
      {header}
      {link && <CopyLeadPage href={link} />}
      {session.prospect_company ? (
        <p className="text-ink-2 wrap-anywhere">{session.prospect_company}</p>
      ) : null}

      {safeNoteLive ? (
        <>
          <section className={signal.reviewCard} aria-labelledby="safe-note-heading">
            <h2 id="safe-note-heading" className="text-xl font-semibold">
              Their page uses your standard note
            </h2>
            <p className="text-ink-2 mt-1">You can keep it live or send an edit.</p>
          </section>
          <section className={`${signal.tile} mt-2`} aria-labelledby="live-note-heading">
            <h2 id="live-note-heading" className={signal.label}>
              Live now · Standard note
            </h2>
            <p className="mt-2 wrap-anywhere whitespace-pre-wrap">{pitchOnPage}</p>
          </section>
        </>
      ) : null}

      {guessedSite || noSite ? <WebsiteCheck sessionId={session.id} domain={guessedSite} /> : null}

      {LEGACY_PAGE && hasTopic && (
        <PitchTools
          sessionId={session.id}
          shownPitch={pitchOnPage}
          edited={Boolean(session.rep_pitch)}
          safeNoteLive={safeNoteLive}
          unapprovedSafeNoteRevision={
            safeNoteLive &&
            session.enrichment_status === 'failed' &&
            session.pitch_approved_revision !== session.details_revision
              ? session.details_revision
              : null
          }
          canRate={Boolean(session.generated_pitch)}
          rating={rating ? { rating: rating.rating, reason: rating.reason } : null}
        />
      )}

      {hasTopic && resolved.rep.reviewBeforeLive && !session.rep_pitch ? (
        session.enrichment_status === 'completed' || session.enrichment_status === 'failed' ? (
          <ApprovePitch
            sessionId={session.id}
            approved={!awaitingApproval}
            seenRevision={session.details_revision}
            seenStatus={session.enrichment_status}
          />
        ) : (
          <p className="text-ink-3 mt-4 text-sm" role="status">
            Still writing this page. Refresh in a moment to read it, then approve.
          </p>
        )
      ) : null}

      <h2 className="mt-6 text-lg font-semibold">
        {awaitingApproval ? 'Preview before publishing' : `What ${who} sees`}
      </h2>

      <div
        data-rep-preview
        className={`${prospectFonts} border-line shadow-lifted mt-3 overflow-hidden rounded-[28px] border`}
      >
        <ProspectView resolved={resolved} preview contactKnown={contactKnown} />
      </div>
      {!stored.card_id && <ConnectCard id={id} title={title} />}
    </div>
  );
}
