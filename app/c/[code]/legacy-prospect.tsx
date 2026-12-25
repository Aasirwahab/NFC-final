import Link from 'next/link';
import styles from '@/app/ui-slice.module.css';
import { BriefcaseBusiness, Globe } from 'lucide-react';
import type { Resolved } from '@/lib/db/landing';
import { parseBookingUrl } from '@/lib/booking/link';
import { availableActions } from '@/lib/landing/actions';
import {
  BOOK_AGAIN_LABEL,
  BOOK_MEETING_LABEL,
  choosePrimaryCta,
  directReplyAction,
  offerBookAfterSave,
  replyLabel,
} from '@/lib/landing/cta';
import { publicWebsiteHref } from '@/lib/domain/public-profile';
import { contactLinks } from '@/lib/landing/contact-links';
import { beforeAfter, chooseArtefact } from '@/lib/landing/artefact';
import { contextLine, greetingName } from '@/lib/landing/meta';
import { PAGE_SWITCHES, type PageSwitches } from '@/lib/landing/page-switches';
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
import { PageFeedback, Pulse } from './switched-off';
import { ProspectRequest } from './prospect-request';
import { ContactRow } from './contact-row';
import { ArtefactPanel } from './artefact';
import { ContactCapture } from './contact-capture';
import { Row, Rows } from './row';
import { businessFallback, ProspectShowcase, showcaseSummary } from './showcase';
import { firstName, Header, NotePanel, Pitch, ProspectIntro } from './prospect-note';
import page from './their-page.module.css';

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
  contactKnown = false,
  switches = PAGE_SWITCHES,
}: {
  resolved: ProspectResolved;
  /** The rep can already reach them (lib/landing/capture.ts). A yes or no, never the contact. */
  contactKnown?: boolean;
  /** Blocks that are off by default (lib/landing/page-switches.ts). */
  switches?: PageSwitches;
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
  const context = contextLine({ first, event: publicEvent, eventDate, met: moment.met });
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

  // With no note there is nothing to act on yet, so the page is for staying in touch; with a
  // note, it asks only when the rep has no way to send it. Never twice, never after a booking,
  // and never on a page the rep has closed or whose form they switched off.
  const hasNote = view.state === 'completed' || view.state === 'crafting';
  const mayCapture =
    rep.contactForm.enabled &&
    !contactKnown &&
    !resolved.booked &&
    !resolved.asked &&
    !['dropped', 'replied'].includes(session.followup_outcome ?? '');
  const captureMain = mayCapture && !hasNote && !preview;
  const capture = (
    <ContactCapture
      code={code}
      first={first}
      mode={hasNote ? 'note' : 'main'}
      // Every page here comes from a recorded conversation (lib/db/landing.ts); say so only then.
      talked={topics.length > 0 || Boolean(customTopic)}
      channels={channels}
      askName={!prospectFirst}
      askCompany={!company}
    />
  );

  // One main action: the calendar, else a direct reply, else asking the rep to reply, else saving
  // the contact. When the capture is the main thing, the same action waits quietly below it.
  const askIsMain = primaryCta === 'reply' && !directReply && !captureMain;
  const saveIsMain =
    primaryCta === 'save' && !directReply && !resolved.booked && !captureMain && !preview;
  const ask = (
    <ProspectRequest
      code={code}
      first={first}
      channels={channels}
      canAsk={canAsk && !directReply}
      primary={askIsMain}
    />
  );
  const bookLabel = bookAgain ? BOOK_AGAIN_LABEL : undefined;
  const action = bookingLink ? (
    <BookMeetingAction
      code={code}
      link={bookingLink}
      label={bookLabel}
      variant={captureMain ? 'quiet' : 'main'}
    />
  ) : saveIsMain ? (
    <SaveContact code={code} repName={first} primary />
  ) : (
    replyAction
  );
  const emailable = emailConfigured() && !preview;

  const artefact =
    view.state === 'pending'
      ? null
      : chooseArtefact({
          topics,
          typedConversation: customTopic ?? null,
          playbook,
          services: business?.services ?? [],
          showcase: resolved.showcase,
        });
  // What the visual already shows is not repeated in the row; the rest of the entry stays there.
  const idea =
    playbook && view.state !== 'pending'
      ? {
          ...playbook,
          why: artefact?.kind === 'before-after' && beforeAfter(playbook.why) ? null : playbook.why,
          checks: artefact?.kind === 'steps' ? [] : playbook.checks,
        }
      : null;
  const ideaLeft = idea && (idea.why || idea.checks.length > 0 || idea.resourceUrl);
  const reach = [
    bookingLink && !resolved.booked && !preview ? 'Book' : null,
    ...(preview ? [] : directContact.map((link) => link.label)),
    canAsk && !directReply && !askIsMain && !preview ? 'Ask for a message' : null,
  ].filter(Boolean);
  const more = [
    emailable ? 'Email me this page' : null,
    !preview && rep.contactForm.enabled ? 'Share your details' : null,
  ].filter(Boolean);

  return (
    // A private note from one person: recognition first, one action, nothing that competes with it.
    <ProspectShell
      rightMoment={env.RIGHT_MOMENT_ENABLED}
      className={`${styles.surface} ${styles.publicPage} ${styles.prospectPage}`}
    >
      <Header rep={rep} business={business} />

      <main className="flex-1">
        {(!saveIsMain || linkedin || website || hasPortfolio || about) && (
          <nav className={styles.quickContact} aria-label="Contact and portfolio">
            {!saveIsMain && (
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
                <BriefcaseBusiness aria-hidden="true" />
                Portfolio
              </a>
            )}
            {about && (
              <a href="#about">
                <BriefcaseBusiness aria-hidden="true" />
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

        {captureMain ? capture : null}
        {/* The status when booked, the calendar once it is opened, a note in the rep's preview. */}
        {resolved.booked ? null : captureMain ? (
          <div className={page.second}>{action}</div>
        ) : askIsMain && !preview ? (
          ask
        ) : askIsMain ? (
          <span className={styles.primaryAction} aria-disabled="true">
            {replyLabel(first)}
          </span>
        ) : action && !(preview && bookingLink) ? (
          <StickyAction enabled={!preview}>{action}</StickyAction>
        ) : null}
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
        {!preview ? (
          <div className={page.exits}>
            {emailable && !resolved.booked ? <a href="#page-action-email-page">Not now</a> : null}
            <a href="#remove-details">Remove my details</a>
          </div>
        ) : null}

        {view.state !== 'pending' ? (
          <NotePanel
            first={first}
            caption={pitchSourceLabel({ problems: topics, customProblems: customTopic })}
          >
            {view.state === 'completed' ? (
              <>
                <Pitch text={view.pitch} signer={rep.fullName} />
                {!resolved.booked && !bookingLink && promisesBooking(view.pitch) ? (
                  <p className={page.small}>
                    Booking isn&rsquo;t set up yet. Save {first}&rsquo;s contact
                    {!preview && rep.contactForm.enabled ? ' or share your details below.' : '.'}
                  </p>
                ) : null}
              </>
            ) : view.state === 'crafting' ? (
              <Crafting
                code={code}
                fallbackPitch={<Pitch text={fallbackPitch} signer={rep.fullName} />}
              />
            ) : (
              <Pitch text={fallbackPitch} signer={rep.fullName} />
            )}
          </NotePanel>
        ) : captureMain ? null : (
          <p className={page.answer}>
            {resolved.booked
              ? 'Save my contact so you can reach me before our meeting.'
              : bookingLink
                ? 'Choose a time to pick up where we left off, or save my contact for later.'
                : 'Save my contact so we can pick up where we left off.'}
          </p>
        )}

        {mayCapture && hasNote && !preview ? capture : null}
        {preview && rep.contactForm.enabled && !resolved.booked ? (
          <p className={page.previewNote}>
            If you have no email or mobile for them, the page asks for one here. It is off in your
            preview.
          </p>
        ) : null}

        {artefact ? <ArtefactPanel artefact={artefact} first={first} /> : null}

        <Rows>
          {hasPortfolio || about ? (
            <Row
              title={hasPortfolio ? 'My work' : `About ${about!.name}`}
              sub={
                hasPortfolio
                  ? showcaseSummary(resolved.showcase)
                  : about!.services.join(', ') || about!.host
              }
            >
              <ProspectShowcase
                showcase={resolved.showcase}
                business={showcaseBusiness}
                // Ordering only: chosen topics and public services, never the typed free text.
                relevance={{
                  topics,
                  services: relevantServices(business?.services ?? [], topics),
                }}
              />
            </Row>
          ) : null}
          {reach.length > 0 || resolved.asked ? (
            <Row title="Get in touch" sub={reach.join(', ')} open={resolved.asked && !askIsMain}>
              {bookingLink && !resolved.booked && !preview ? (
                <BookMeetingAction code={code} link={bookingLink} label={bookLabel} variant="row" />
              ) : null}
              {!preview ? <ContactRow links={directContact} /> : null}
              {!preview && !askIsMain ? ask : null}
            </Row>
          ) : !preview && !askIsMain ? (
            // Nothing to offer, but a request made earlier can still be withdrawn here.
            ask
          ) : null}
          {idea && ideaLeft ? (
            <Row title={`An idea from ${first}`} sub={idea.why ?? 'Something useful to read'}>
              <PlaybookBlock playbook={idea} repName={first} />
            </Row>
          ) : null}
          {business && services.length > 0 && !about && view.state !== 'crafting' ? (
            <Row title={`What ${business.companyName} does`} sub={services.join(', ')}>
              <ul className={styles.quietList}>
                {services.map((service) => (
                  <li key={service} dir="auto">
                    {service}
                  </li>
                ))}
              </ul>
            </Row>
          ) : null}
          {more.length > 0 ? (
            <Row title="More" sub={more.join(', ')}>
              {emailable ? <EmailMe code={code} repFirstName={first} /> : null}
              {!preview && rep.contactForm.enabled ? (
                <LeaveDetails
                  code={code}
                  first={first}
                  config={rep.contactForm}
                  canEdit={!resolved.screenQr}
                />
              ) : null}
            </Row>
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
        </Rows>

        {switches.pulse && view.state === 'completed' && !resolved.booked && pulseTopic ? (
          <Pulse key={code} topic={pulseTopic} first={first} />
        ) : null}
        {switches.feedback && !preview && view.state === 'completed' ? (
          <PageFeedback key={code} code={code} first={first} />
        ) : null}
        <TrustStrip first={first} website={null} />
      </main>

      <Footer removeCode={preview ? undefined : code} privacy={false}>
        {!resolved.screenQr ? (
          <p className="basis-full">Anyone with this link can view this page</p>
        ) : null}
      </Footer>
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
    <section className={styles.playbook} aria-label={`An idea from ${repName}`}>
      {playbook.why ? <p dir="auto">{playbook.why}</p> : null}
      {playbook.checks.length > 0 ? (
        <ul>
          {playbook.checks.map((check) => (
            <li key={check} dir="auto">
              {check}
            </li>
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
          <div id="remove-details">
            <RemoveDetails code={removeCode} />
          </div>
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
