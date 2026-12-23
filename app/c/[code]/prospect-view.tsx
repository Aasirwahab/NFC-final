import Link from 'next/link';
import styles from '@/app/ui-slice.module.css';
import { ChevronRight, Globe, Layers } from 'lucide-react';
import type { Resolved } from '@/lib/db/landing';
import { parseBookingUrl } from '@/lib/booking/link';
import { availableActions } from '@/lib/landing/actions';
import {
  BOOK_AGAIN_LABEL,
  BOOK_MEETING_LABEL,
  choosePrimaryCta,
  directReplyAction,
  offerBookAfterSave,
} from '@/lib/landing/cta';
import { publicWebsiteHref } from '@/lib/domain/public-profile';
import { contactLinks } from '@/lib/landing/contact-links';
import { formatEventDate, greetingName } from '@/lib/landing/meta';
import { pageMoment, pickZone } from '@/lib/landing/moment';
import { openingLine } from '@/lib/chat/assistant';
import {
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
import { Pulse } from './pulse';
import { PageFeedback } from './page-feedback';
import { ProspectRequest } from './prospect-request';
import { ContactRow } from './contact-row';
import { businessFallback, ProspectShowcase } from './showcase';
import { firstName, Header, Pitch, ProspectIntro } from './prospect-note';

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
  visitorZone = null,
}: {
  resolved: ProspectResolved;
  /** The visitor's time zone, when the host knows it. */
  visitorZone?: string | null;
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

  const pulseTopic = lead || business?.services?.find((service) => service.trim());
  const first = firstName(rep.fullName);
  const tagline = business?.tagline?.trim() || null;
  const directReply = bookingLink
    ? null
    : directReplyAction({ phone: rep.whatsappPhone, contactEmail: rep.contactEmail }, first);
  const channels = offeredChannels(rep.followupPrefs);
  const canAsk = !resolved.booked && resolved.repliesOpen && channels.length > 0;
  const primaryCta = choosePrimaryCta({
    hasBooking: Boolean(bookingLink),
    canReply: canAsk,
  });
  const moment = pageMoment({
    now: new Date(),
    zone: pickZone(visitorZone, rep.timezone),
    metZone: pickZone(null, rep.timezone),
    registeredAt: session.registered_at,
    eventDate,
    firstViewedAt: session.first_viewed_at,
    hasBooking: Boolean(bookingLink),
    bookingOpened: resolved.bookingOpened,
    booked: resolved.booked,
    asked: resolved.asked,
    closed: ['dropped', 'replied'].includes(session.followup_outcome ?? ''),
  });
  const bookAgain = moment.nudge === 'book';
  // Takes the tagline's place for someone who has already read it, so nothing is added.
  const nudge = bookAgain
    ? 'Still want to find a time?'
    : moment.nudge === 'back'
      ? 'Let’s pick up where we left off.'
      : null;
  const metaDate = publicEvent ? formatEventDate(eventDate) : null;
  const context = publicEvent
    ? moment.met
      ? `Good to meet you at ${publicEvent} ${moment.met}`
      : metaDate
        ? `${publicEvent} · ${metaDate}`
        : `Great meeting you at ${publicEvent}`
    : `A note from ${first}`;
  const companyLine = [company, topics.length > 1 ? `Also: ${topics.slice(1).join(', ')}` : null]
    .filter(Boolean)
    .join(' · ');
  const directContact = contactLinks({
    phone: rep.callPhone,
    contactEmail: rep.contactEmail,
  }).filter((link) => link.href !== directReply?.href || resolved.booked);
  const website = publicWebsiteHref(business?.website);
  const hasPortfolio = resolved.showcase.items.length > 0 || Boolean(resolved.showcase.quote);
  // Public profile only: relevant services first, then the rest, and the checked website.
  const showcaseBusiness = business
    ? {
        companyName: business.companyName,
        services: [...services, ...(business.services ?? [])],
        website,
      }
    : null;
  // With no showcase, the About fallback lists the services, so the disclosure would repeat them.
  const about = !hasPortfolio ? businessFallback(showcaseBusiness) : null;
  const replyAction =
    directReply &&
    (preview ? (
      <span className={styles.primaryAction} aria-disabled="true">
        {directReply.label}
      </span>
    ) : (
      <a className={styles.primaryAction} href={directReply.href}>
        {directReply.label}
      </a>
    ));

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
              {replyAction ?? <SaveContact code={code} repName={first} primary preview={preview} />}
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

  // A booked page has no booking bar. Keep the vCard accessible even if the
  // rep subsequently removes the calendar. Otherwise give Save one home only.
  const saveInBar = !resolved.booked && !preview && !directReply && primaryCta === 'save';
  const primaryAction = bookingLink ? (
    <BookMeetingAction
      code={code}
      link={bookingLink}
      label={bookAgain ? BOOK_AGAIN_LABEL : undefined}
    />
  ) : saveInBar ? (
    <SaveContact code={code} repName={first} primary />
  ) : (
    replyAction
  );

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
        {(!saveInBar || linkedin || website || hasPortfolio || about) && (
          <nav className={styles.quickContact} aria-label="Contact and portfolio">
            {!saveInBar && (
              <SaveContact
                code={code}
                repName={first}
                compact
                preview={preview}
                bookLabel={
                  offerBookAfterSave({ hasBooking: bookingLink?.kind === 'cal' }) &&
                  !resolved.booked
                    ? BOOK_MEETING_LABEL
                    : undefined
                }
              />
            )}
            {hasPortfolio && (
              <a href="#portfolio">
                <Layers aria-hidden="true" />
                Portfolio
              </a>
            )}
            {about && (
              <a href="#about">
                <Layers aria-hidden="true" />
                About
              </a>
            )}
            {linkedin && (
              <LinkedInConnect
                code={code}
                href={linkedin}
                repName={first}
                preview={preview}
                compact
              />
            )}
            {website &&
              (preview ? (
                <span aria-disabled="true">
                  <Globe aria-hidden="true" />
                  Website
                </span>
              ) : (
                <a href={website} target="_blank" rel="noopener noreferrer">
                  <Globe aria-hidden="true" />
                  Website
                </a>
              ))}
          </nav>
        )}
        <ProspectIntro
          context={context}
          greeting={moment.greeting}
          prospectFirst={prospectFirst}
          lead={lead}
          tagline={nudge ?? tagline}
          companyLine={companyLine}
        />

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
              {!resolved.booked && !bookingLink && promisesBooking(view.pitch) ? (
                <p className="text-ink-2 mt-3 text-[13px]">
                  Booking isn&rsquo;t set up yet. Save {first}&rsquo;s contact
                  {!preview && rep.contactForm.enabled ? ' or share your details below.' : '.'}
                </p>
              ) : null}
            </>
          ) : view.state === 'crafting' ? (
            <Crafting code={code} fallbackPitch={fallbackPitch} />
          ) : view.state === 'failed' ? (
            <Pitch text={fallbackPitch} signer={rep.fullName} />
          ) : (
            <p className={styles.pitch}>
              {resolved.booked
                ? 'Save my contact so you can reach me before our meeting.'
                : bookingLink
                  ? 'Choose a time to pick up where we left off, or save my contact for later.'
                  : 'Save my contact so we can pick up where we left off.'}
            </p>
          )}
        </section>

        <ProspectShowcase
          showcase={resolved.showcase}
          business={showcaseBusiness}
          // Ordering only: chosen topics and public services, never the typed free text.
          relevance={{
            topics,
            services: relevantServices(business?.services ?? [], topics),
          }}
        />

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
          {preview && !resolved.booked ? replyAction : null}
          {!preview ? <ContactRow links={directContact} /> : null}
          {emailConfigured() && !preview ? <EmailMe code={code} repFirstName={first} /> : null}
          {!preview && rep.contactForm.enabled ? (
            <LeaveDetails
              code={code}
              first={first}
              config={rep.contactForm}
              canEdit={!resolved.screenQr}
            />
          ) : null}
        </section>
        <TrustStrip first={first} website={null} />

        {playbook && view.state !== 'pending' ? (
          <PlaybookBlock playbook={playbook} repName={first} />
        ) : null}

        {business && services.length > 0 && !about && view.state !== 'crafting' ? (
          <SolutionPoints services={services} companyName={business.companyName} />
        ) : null}

        {view.state === 'completed' && !resolved.booked && pulseTopic ? (
          <Pulse key={code} topic={pulseTopic} first={first} />
        ) : null}

        {!preview && view.state === 'completed' ? (
          <PageFeedback key={code} code={code} first={first} />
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

      {!preview ? (
        <ProspectRequest
          code={code}
          first={first}
          channels={channels}
          canAsk={canAsk && !directReply}
          primary={primaryCta === 'reply' && !directReply}
          footer={footer}
        >
          {resolved.booked ? null : primaryAction}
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
