import { Building2, CalendarDays, Globe } from 'lucide-react';
import styles from '@/app/ui-slice.module.css';
import type { Resolved } from '@/lib/db/landing';
import { parseBookingUrl } from '@/lib/booking/link';
import { publicWebsiteHref } from '@/lib/domain/public-profile';
import { bookLabel } from '@/lib/landing/cta';
import { contactLinks } from '@/lib/landing/contact-links';
import { formatMetTime } from '@/lib/landing/meta';
import { HeldWatcher } from './held-watcher';
import { offeredChannels } from '@/lib/domain/followup-prefs';
import { ContactCapture } from './contact-capture';
import { ContactRow } from './contact-row';
import { Row, Rows } from './row';
import page from './their-page.module.css';
import { ProspectShowcase, showcaseSummary } from './showcase';
import { Header } from './prospect-note';
import { Footer } from './legacy-prospect';
import { SaveContact } from './save-contact';
import { ShareDetails } from './share-details';
import { StickyAction } from './sticky-action';
import { TrustStrip } from './trust-strip';

/**
 * "One card, two jobs" (2026-09-25 review).
 *
 * A card with no live prospect — not yet registered, released, or voided after a
 * mix-up at the table — is the rep's own business card. Whoever holds it sees who
 * gave it to them, what they do, and how to reach them. No card is ever a dead end:
 * no signal at the venue, a forgotten registration and a wrong card handed over
 * all land here instead of on a 404.
 *
 * Only the rep's public face. There is no session, so nothing about any prospect
 * can appear, and nothing here is counted as a tap.
 */
type OwnerResolved = Extract<Resolved, { audience: 'owner' }>;

export function OwnerCard({
  resolved,
  contactKnown = false,
}: {
  resolved: OwnerResolved;
  /** Someone already left a way to reach them on this card's live lead. */
  contactKnown?: boolean;
}) {
  const { code, rep, business } = resolved;
  const first = rep.fullName.trim().split(/\s+/)[0] || rep.fullName;
  const booking = parseBookingUrl(rep.bookingUrl);
  const website = publicWebsiteHref(business?.website);
  const links = contactLinks({
    phone: rep.callPhone,
    contactEmail: rep.contactEmail,
    linkedinUrl: rep.linkedinUrl,
    website: business?.website,
  });
  const metTime = resolved.met?.eventName
    ? formatMetTime(resolved.met.registeredAt, rep.timezone)
    : null;
  // A live session with no details yet, on a physical card: the rep is on their way to write one.
  const writing = Boolean(resolved.sessionId) && !resolved.screenQr;
  const tagline = business?.tagline?.trim();
  const company = business?.companyName?.trim();
  const services = (business?.services ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);

  // The page's one job here is to swap details. A Phone Card with no live lead takes none.
  const capture = !contactKnown && !(resolved.screenQr && !resolved.sessionId);
  const bookButton = booking ? (
    // A plain link, not the embed: there is no session to attach a
    // booking to, and the rep's booking page stands on its own.
    <>
      <a
        href={booking.kind === 'cal' ? `${booking.calOrigin}/${booking.calLink}` : booking.href}
        target="_blank"
        rel="noopener noreferrer"
        className={capture ? page.quietButton : styles.primaryAction}
      >
        <CalendarDays className="h-4 w-4" aria-hidden="true" />
        {booking.kind === 'cal' ? bookLabel(booking.calLink, first) : `Book a call with ${first}`}
      </a>
      {booking.kind === 'external' ? (
        <p className="text-ink-3 mt-1 text-center text-[12px] wrap-anywhere">
          Opens {booking.host}
        </p>
      ) : null}
    </>
  ) : null;

  return (
    <div
      className={`${styles.surface} ${styles.publicPage} ${styles.ownerPage} ${styles.prospectPage}`}
    >
      <Header rep={rep} business={business} />

      <main className="flex-1">
        <h1
          className={`${styles.headline} ${styles.greeting}`}
          data-size={first.length <= 2 ? 'l' : first.length <= 5 ? 'm' : 's'}
        >
          Meet {first}
        </h1>
        {/* No prospect is known here, so the welcome is generic: only the rep's own words follow. */}
        <p className={styles.handwritten}>Good to meet you.</p>
        {resolved.met?.eventName ? (
          <p className={styles.metaLine}>
            <span className={styles.signalDot} aria-hidden="true" />
            {`We met at ${resolved.met.eventName}${metTime ? ` · ${metTime}` : ''}`}
          </p>
        ) : null}
        {tagline ? (
          <p className={styles.tagline}>
            <bdi>{tagline}</bdi>
          </p>
        ) : null}

        {writing ? (
          <>
            <p className={styles.writingPill} role="status">
              <span className={styles.writingDots} aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              {first} is writing you a personal note. It appears here.
            </p>
            <HeldWatcher code={code} waitingFor="writing" />
          </>
        ) : null}

        {resolved.screenQr ? <HeldWatcher code={code} waitingFor="portfolio" /> : null}

        {capture ? (
          <ContactCapture
            code={code}
            first={first}
            mode="swap"
            channels={offeredChannels(rep.followupPrefs)}
            askName
            askCompany
          />
        ) : null}
        <div className={styles.ownerActions}>
          {/* One dominant action: the capture, else (docked) the calendar, else the contact. */}
          {capture ? (
            bookButton
          ) : (
            <StickyAction>
              {bookButton ?? <SaveContact code={code} repName={first} primary />}
            </StickyAction>
          )}
          {capture || booking ? <SaveContact code={code} repName={first} /> : null}
        </div>
        <ContactRow links={links} variant="portfolio" />

        <Rows>
          {resolved.showcase.items.length > 0 || resolved.showcase.quote ? (
            <Row title="My work" sub={showcaseSummary(resolved.showcase)}>
              <ProspectShowcase showcase={resolved.showcase} />
            </Row>
          ) : null}
          {services.length > 0 ? (
            <Row title={`What ${first} does`} sub={services.join(', ')}>
              <ul className={styles.quietList}>
                {services.map((service) => (
                  <li key={service} dir="auto">
                    {service}
                  </li>
                ))}
              </ul>
            </Row>
          ) : null}
          {company || website ? (
            <Row
              title="Business details"
              sub={[company, website ? new URL(website).host.replace(/^www\./, '') : null]
                .filter(Boolean)
                .join(', ')}
            >
              {company ? (
                <div className={styles.publicDetail}>
                  <Building2 aria-hidden="true" className="h-5 w-5" />
                  <div>
                    <span>Company</span>
                    <p dir="auto">{company}</p>
                  </div>
                </div>
              ) : null}
              {website ? (
                <a
                  href={website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={styles.publicDetail}
                >
                  <Globe aria-hidden="true" className="h-5 w-5" />
                  <div>
                    <span>Website</span>
                    <p>{business?.website}</p>
                  </div>
                </a>
              ) : null}
            </Row>
          ) : null}
          <Row title="Share more details" sub="Name, email, mobile, a note">
            <ShareDetails code={code} first={first} />
          </Row>
        </Rows>
        {services.length === 0 ? (
          <p className={`${styles.tagline} mt-7`}>
            Happy to talk about what you&rsquo;re looking for.
          </p>
        ) : null}
        <TrustStrip first={first} website={null} />
      </main>

      <Footer removeCode={resolved.screenQr || resolved.sessionId ? code : undefined} />
    </div>
  );
}
