import Link from 'next/link';
import styles from '@/app/ui-slice.module.css';
import { ChevronRight } from 'lucide-react';
import type { Resolved } from '@/lib/db/landing';
import { parseBookingUrl } from '@/lib/booking/link';
import { availableActions } from '@/lib/landing/actions';
import {
  BOOK_MEETING_LABEL,
  choosePrimaryCta,
  directReplyAction,
  offerBookAfterSave,
} from '@/lib/landing/cta';
import { contactLinks } from '@/lib/landing/contact-links';
import { formatEventDate, greetingName } from '@/lib/landing/meta';
import { openingLine } from '@/lib/chat/assistant';
import {
  midSentence,
  pitchParagraphs,
  promisesBooking,
  publicEventName,
  relevantServices,
  templatePitch,
} from '@/lib/domain/pitch';
import { pitchSourceLabel } from '@/lib/landing/pitch-source';
import { emailConfigured } from '@/lib/email/mailer';
import { env } from '@/lib/env';
import { Booking, BookMeetingAction } from './booking';
import { StickyAction } from './sticky-action';
import { ProspectShell } from './prospect-shell';
import { ChatWidget } from './chat-widget';
import { EmailMe } from './email-me';
import { linkedinHref } from '@/lib/domain/linkedin';
import { offeredChannels } from '@/lib/domain/followup-prefs';
import { LinkedInConnect } from './linkedin-connect';
import { LeaveDetails } from './leave-details';
import { RemoveDetails } from './remove-details';
import { VisitMark } from './visit-mark';
import { Crafting } from './crafting';
import { HeldWatcher } from './held-watcher';
import { SaveContact } from './save-contact';
import { TrustStrip } from './trust-strip';
import { ProspectRequest } from './prospect-request';
import { ContactRow } from './contact-row';
import { ProspectShowcase } from './showcase';

/**
 * The prospect landing page (spec §16). THIS IS THE PRODUCT — everything else
 * exists to make this page good.
 *
 * Non-negotiables, all enforced below:
 *   - Never show a raw error. Any unhandled exception renders the generic page.
 *   - Never echo the memorable note. It is not even loaded from the database.
 *   - Never announce the AI. No "AI-generated" label, no robot iconography.
 *   - Visible How it works and Privacy links, both real pages.
 *   - Problem-specific CTA, derived from the selected problem.
 *   - Cached, never generated on tap. The tap is a read.
 *   - Mobile only. It is being viewed on a phone.
 */

type ProspectResolved = Extract<Resolved, { audience: 'prospect' }>;

export function ProspectView({
  resolved,
  preview = false,
}: {
  resolved: ProspectResolved;
  /** The rep's own preview (§14.5): the page as-is, but nothing that spends the prospect's questions. */
  preview?: boolean;
}) {
  const { session, rep, business, eventName, eventDate, view, code, playbook, held } = resolved;

  const pitchInput = {
    prospectName: session.prospect_name,
    prospectCompany: session.prospect_company,
    problems: session.problems,
    customProblems: null,
    hasTypedConversation: Boolean(session.custom_problems?.trim()),
    repName: firstName(rep.fullName),
    businessName: business?.companyName ?? null,
    services: business?.services ?? [],
    eventName,
    hasBooking: Boolean(parseBookingUrl(rep.bookingUrl)),
  };

  const fallbackPitch = templatePitch(pitchInput);
  // No link, no button: a dead button on this page is worse than none (§16).
  const bookingLink = parseBookingUrl(rep.bookingUrl);
  const linkedin = linkedinHref(rep.linkedinUrl);
  const actions = availableActions(
    { rep: { booking_url: rep.bookingUrl, linkedin_url: rep.linkedinUrl } },
    { emailEnabled: emailConfigured(), preview },
  );
  const publicEvent = publicEventName(eventName);
  const prospectFirst = greetingName(session.prospect_name);
  const topics = session.problems.filter((problem) => problem.trim());
  const company = session.prospect_company?.trim();
  const customTopic = session.custom_problems?.trim();
  // Only the rep's chosen topics are shown: free text they typed may be rough
  // or private, so it informs the pitch but never appears verbatim here.
  const lead = topics[0] ?? null;
  const services = relevantServices(business?.services ?? [], [...topics, customTopic ?? '']);

  const first = firstName(rep.fullName);
  const tagline = business?.tagline?.trim() || null;
  const directReply = bookingLink
    ? null
    : directReplyAction({ phone: rep.whatsappPhone, contactEmail: rep.contactEmail }, first);
  const primaryCta = choosePrimaryCta({
    hasBooking: Boolean(bookingLink),
    canReply: !preview && resolved.repliesOpen,
  });
  const metaDate = publicEvent ? formatEventDate(eventDate) : null;
  // LinkedIn and the website already have their own place on this page: only direct contact is added.
  const directContact = contactLinks({
    phone: rep.callPhone,
    contactEmail: rep.contactEmail,
  }).filter((link) => link.kind === 'call' || link.kind === 'email');
  const hasMore =
    Boolean(directReply) ||
    primaryCta !== 'save' ||
    Boolean(linkedin) ||
    directContact.length > 0 ||
    (emailConfigured() && !preview) ||
    (!preview && rep.contactForm.enabled);

  // Held for the rep's review: a calm holding page. No pitch, no booking, no chat, and no
  // claim about when it will be ready. Removing details and the privacy links stay.
  if (held) {
    return (
      <div className={`${styles.surface} ${styles.publicPage} ${styles.prospectPage}`}>
        <Header rep={rep} business={business} />
        <main className="flex-1">
          {!preview ? <HeldWatcher code={code} /> : null}
          <h1 className={styles.headline}>{first} is preparing this page</h1>
          <p className={styles.companyLine}>
            It is not ready to show yet. You can save {first}&rsquo;s contact in the meantime.
          </p>
          <div className={styles.cta}>
            <StickyAction enabled={!preview}>
              {directReply ? (
                <a className={styles.primaryAction} href={directReply.href}>
                  {directReply.label}
                </a>
              ) : (
                <SaveContact code={code} repName={first} primary />
              )}
            </StickyAction>
            <div className={styles.quietActions}>
              {directReply ? <SaveContact code={code} repName={first} preview={preview} /> : null}
              {linkedin ? (
                <LinkedInConnect code={code} href={linkedin} repName={first} preview={preview} />
              ) : null}
            </div>
          </div>
          <TrustStrip first={first} website={business?.website} />
        </main>
        <Footer removeCode={preview ? undefined : code} privacy={false} />
      </div>
    );
  }

  const primaryAction = bookingLink ? (
    <BookMeetingAction code={code} link={bookingLink} />
  ) : directReply ? (
    <a className={styles.primaryAction} href={directReply.href}>
      {directReply.label}
    </a>
  ) : primaryCta === 'save' ? (
    <SaveContact code={code} repName={first} primary />
  ) : null;

  const footer = (
    <Footer removeCode={preview ? undefined : code} privacy={false}>
      {!resolved.screenQr ? (
        <p className="basis-full">Anyone with this link can view this page</p>
      ) : null}
    </Footer>
  );

  return (
    // A private note from one person: recognition first, one action, nothing that competes with it.
    <ProspectShell className={`${styles.surface} ${styles.publicPage} ${styles.prospectPage}`}>
      <Header rep={rep} business={business} />

      <main className="flex-1">
        {/* Context first (where we met), then the greeting, then what it is about. */}
        <p className={styles.metaLine}>
          <span className={styles.signalDot} aria-hidden="true" />
          {publicEvent
            ? metaDate
              ? `${publicEvent} · ${metaDate}`
              : `Great meeting you at ${publicEvent}`
            : `A note from ${first}`}
        </p>
        <h1
          className={prospectFirst ? `${styles.headline} ${styles.greeting}` : styles.headline}
          data-size={prospectFirst ? greetingSize(prospectFirst) : undefined}
        >
          {prospectFirst
            ? `Hi ${prospectFirst}`
            : lead
              ? `About ${midSentence(lead)}`
              : `Nice to meet you`}
        </h1>
        {prospectFirst && lead ? (
          <h2 className={styles.topicLine}>About {midSentence(lead)}</h2>
        ) : null}
        <div className={styles.arrive}>
          {/* The rep's own one-line promise, from their business profile. Nothing is made up. */}
          {tagline ? <p className={styles.outcomeLine}>{tagline}</p> : null}
          {company || topics.length > 1 ? (
            <p className={styles.companyLine}>
              {[company, topics.length > 1 ? `Also: ${topics.slice(1).join(', ')}` : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
          ) : null}
        </div>

        <div className={styles.rule} aria-hidden="true" />

        <section
          className={styles.pitchSection}
          aria-label={`A note from ${firstName(rep.fullName)}`}
        >
          {/* Where the note came from. Never the typed text, only whether there was any. */}
          {view.state === 'completed' || view.state === 'crafting' || view.state === 'failed' ? (
            <p className={styles.sourceCaption}>
              {pitchSourceLabel({ problems: topics, customProblems: customTopic })}
            </p>
          ) : null}
          {view.state === 'completed' ? (
            <>
              <Pitch text={view.pitch} signer={rep.fullName} />
              {!bookingLink && promisesBooking(view.pitch) ? (
                <p className="text-ink-2 mt-3 text-[13px]">
                  Booking isn&rsquo;t set up yet. Save {first}&rsquo;s contact or share your details
                  below.
                </p>
              ) : null}
            </>
          ) : view.state === 'crafting' ? (
            <Crafting code={code} fallbackPitch={fallbackPitch} />
          ) : view.state === 'failed' ? (
            <Pitch text={fallbackPitch} signer={rep.fullName} />
          ) : (
            <PendingBody
              eventName={publicEvent}
              business={business}
              hasBooking={Boolean(bookingLink)}
            />
          )}
        </section>

        <section className={styles.cta}>
          {bookingLink || resolved.booked ? (
            <Booking
              sessionId={session.id}
              prospectName={session.prospect_name}
              link={bookingLink}
              preview={preview}
              first={first}
              booked={resolved.booked}
            />
          ) : null}
          {preview && !resolved.booked && !bookingLink ? primaryAction : null}
          {hasMore ? (
            <details className={styles.moreWays}>
              <summary>More ways to connect</summary>
              <div className={styles.quietActions}>
                {primaryCta !== 'save' || directReply ? (
                  <SaveContact
                    code={code}
                    repName={first}
                    preview={preview}
                    bookLabel={
                      offerBookAfterSave({ hasBooking: bookingLink?.kind === 'cal' }) &&
                      !resolved.booked
                        ? BOOK_MEETING_LABEL
                        : undefined
                    }
                  />
                ) : null}
                {linkedin ? (
                  <LinkedInConnect
                    code={code}
                    href={linkedin}
                    repName={first}
                    preview={Boolean(preview)}
                  />
                ) : null}
              </div>
              <ContactRow links={directContact} />
              {emailConfigured() && !preview ? <EmailMe code={code} repFirstName={first} /> : null}
              {!preview && rep.contactForm.enabled ? (
                <LeaveDetails
                  code={code}
                  first={first}
                  config={rep.contactForm}
                  canEdit={!resolved.screenQr}
                />
              ) : null}
            </details>
          ) : null}
        </section>
        <TrustStrip first={first} website={business?.website} />

        {playbook && view.state !== 'pending' ? (
          <PlaybookBlock playbook={playbook} repName={first} />
        ) : null}

        {/* Optional: whatever the rep added in Settings; renders nothing when empty. */}
        <ProspectShowcase showcase={resolved.showcase} />

        {business && services.length > 0 && view.state !== 'crafting' ? (
          <SolutionPoints services={services} companyName={business.companyName} />
        ) : null}

        <div className={styles.chatRegion}>
          <ChatWidget
            code={code}
            repFirstName={first}
            opening={openingLine(firstName(rep.fullName), lead)}
            enabled={env.CHAT_ENABLED}
            actions={actions}
            preview={preview}
          />
        </div>
      </main>

      {!resolved.booked && !preview ? (
        <ProspectRequest
          code={code}
          first={first}
          channels={offeredChannels(rep.followupPrefs)}
          canAsk={resolved.repliesOpen}
          primary={primaryCta === 'reply' && !directReply}
          footer={footer}
        >
          {primaryAction}
        </ProspectRequest>
      ) : (
        footer
      )}
    </ProspectShell>
  );
}

/**
 * What the rep wrote about this problem, shown as they wrote it: why it usually
 * happens, up to three things worth checking, and an optional link. Nothing here is
 * generated, so nothing here can be invented. It is the "something for you" in the note.
 */
function PlaybookBlock({
  playbook,
  repName,
}: {
  playbook: NonNullable<ProspectResolved['playbook']>;
  repName: string;
}) {
  return (
    <section className={styles.playbook}>
      <h2>An idea from {repName}</h2>
      {playbook.why ? <p>{playbook.why}</p> : null}
      {playbook.checks.length > 0 ? (
        <ul>
          {playbook.checks.map((check) => (
            <li key={check}>{check}</li>
          ))}
        </ul>
      ) : null}
      {playbook.resourceUrl ? (
        <a href={playbook.resourceUrl} target="_blank" rel="noopener noreferrer">
          A useful read
        </a>
      ) : null}
    </section>
  );
}

/** "Director · Acme", but not "Director, Acme · Acme" when the title already names it. */
function titleLine(title: string | null, company: string | null): string {
  const t = title?.trim() || null;
  const c = company?.trim() || null;
  if (t && c && t.toLowerCase().includes(c.toLowerCase())) return t;
  return [t, c].filter(Boolean).join(' · ');
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName;
}

/** The big greeting shrinks for long names so it never runs off a phone. */
function greetingSize(name: string): 'l' | 'm' | 's' {
  const length = `Hi ${name}`.length;
  return length <= 7 ? 'l' : length <= 10 ? 'm' : 's';
}

function initials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '?';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

export function Header({
  rep,
  business,
  children,
}: {
  children?: React.ReactNode;
  rep: ProspectResolved['rep'];
  business: ProspectResolved['business'];
}) {
  return (
    <header className="flex items-center gap-3.5">
      {rep.photoUrl ? (
        /*
         * A plain <img> on purpose. photo_url is an arbitrary URL the rep typed,
         * so next/image would reject any host not in remotePatterns and the rep
         * would silently lose their face on the one page that must not look
         * broken. Revisit when photos move to Supabase Storage on a known host.
         */
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={rep.photoUrl}
          alt=""
          width={56}
          height={56}
          className="border-line h-14 w-14 shrink-0 rounded-full border object-cover"
        />
      ) : (
        <div
          aria-hidden="true"
          className="bg-accent-soft text-accent font-display flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-lg font-semibold"
        >
          {initials(rep.fullName)}
        </div>
      )}

      <div className="min-w-0">
        <p className="font-display text-ink truncate text-[17px] font-semibold tracking-tight">
          {rep.fullName}
        </p>
        <p className="text-ink-2 truncate text-sm">
          {titleLine(rep.title, business?.companyName ?? null)}
        </p>
      </div>
      {children}
    </header>
  );
}

function Pitch({ text, signer }: { text: string; signer: string }) {
  // Two short paragraphs are enough to read at a glance; the rest opens on tap.
  // A trailing sign-off ("— Sam") stays visible.
  const { body, signOff } = pitchParagraphs(text, signer);
  const shown = body.slice(0, 2);
  const rest = body.slice(2);
  return (
    <div className={`${styles.pitch} ${styles.arrive}`}>
      {shown.map((paragraph, index) => (
        <p key={index}>{paragraph}</p>
      ))}
      {rest.length > 0 ? (
        <details className={styles.more}>
          <summary>Read the rest</summary>
          {rest.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </details>
      ) : null}
      {signOff ? (
        // The rep's first name as a handwritten signature; the text stays real text.
        <p className={styles.signOff}>
          <span className={styles.signature}>{firstName(signer)}</span>
        </p>
      ) : null}
    </div>
  );
}

/**
 * The `pending` state: the rep registered the card but never filled in the
 * details. Warm and generic — honest, still useful, better than a blank page.
 */
function PendingBody({
  eventName,
  business,
  hasBooking,
}: {
  eventName: string | null;
  business: ProspectResolved['business'];
  hasBooking: boolean;
}) {
  return (
    <div className={styles.pitch}>
      <p>{eventName ? `Great to meet you at ${eventName}.` : 'Great to meet you the other day.'}</p>
      {business?.tagline ? <p>{business.tagline}</p> : null}
      <p>
        {hasBooking
          ? 'If you want to pick up where we left off, choose a time below to talk it through.'
          : 'If you want to pick up where we left off, reply below or save my contact.'}
      </p>
    </div>
  );
}

function SolutionPoints({ services, companyName }: { services: string[]; companyName: string }) {
  const points = services
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 3);

  if (points.length === 0) return null;

  // Collapsed by default: the idea above is the proof, this is the reference.
  return (
    <details className={styles.services}>
      <summary>
        <span>What {companyName} does</span>
        <ChevronRight aria-hidden="true" className="h-[18px] w-[18px]" />
      </summary>
      <ul>
        {points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
    </details>
  );
}

export function Footer({
  removeCode,
  children,
  privacy = true,
}: {
  removeCode?: string;
  /** False on pages whose trust strip already links Privacy: it appears once per page. */
  privacy?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <footer className={styles.footer}>
      {children}
      {/*
       * The acquisition loop (2026-09-25 review): whoever is holding this card
       * goes to events and hands out cards — exactly who INSIGNAR is for.
       */}
      {/* The acquisition loop stays, but quiet: this page belongs to the prospect. */}
      {/* This is what defuses the "what is this?" reaction (§16). Both are real pages. */}
      <div className="flex gap-4">
        <Link
          href="/how-it-works"
          className="[@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-2 underline underline-offset-2"
        >
          Why am I seeing this?
        </Link>
        {privacy ? (
          <Link
            href="/privacy"
            className="[@media(hover:hover)_and_(pointer:fine)]:hover:text-ink-2 underline underline-offset-2"
          >
            Privacy
          </Link>
        ) : null}
      </div>
      {removeCode ? (
        <>
          <VisitMark code={removeCode} />
          <RemoveDetails code={removeCode} />
        </>
      ) : null}
      <p className="mt-4 w-full basis-full text-[12px]">
        <Link href="/?ref=card" className="text-ink-3">
          Made with INSIGNAR
        </Link>
      </p>
    </footer>
  );
}
