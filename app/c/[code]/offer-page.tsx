import { ChevronRight, Globe, MessageCircle, Phone, Play, UserPlus } from 'lucide-react';
import type { Resolved } from '@/lib/db/landing';
import { emailConfigured } from '@/lib/email/mailer';
import { env } from '@/lib/env';
import { publicEventName } from '@/lib/domain/pitch';
import { formatEventDate } from '@/lib/landing/meta';
import { offerMoment } from '@/lib/landing/offer';
import { availableActions } from '@/lib/landing/actions';
import { contactLinks, whatsappHref } from '@/lib/landing/contact-links';
import { exampleUrl } from '@/lib/rep/offer-fields';
import { parseBookingUrl } from '@/lib/booking/link';
import { askLabel, firstName, initials } from './prospect-note';
import { StandActions, EmailBox, SocialLink } from './offer-actions';
import { ChatWidget } from './chat-widget';
import { VisitMark } from './visit-mark';
import { RemoveDetails } from './remove-details';
import { Booking, BookMeetingAction } from './booking';
import { ProspectRequest } from './prospect-request';
import { HeldWatcher } from './held-watcher';
import { CtaChainProvider } from './cta-chain';
import css from './offer.module.css';

type Card = Extract<Resolved, { audience: 'prospect' | 'owner' }>;
type Sample = {
  moment: 'stand' | 'saved' | 'later';
  exampleLabel: string;
  stepsTitle: string;
  benefit: string;
  tilePrice: string;
};

export function OfferPage({
  resolved,
  preview = false,
  contactKnown = false,
  sample,
}: {
  resolved: Card;
  preview?: boolean;
  contactKnown?: boolean;
  sample?: Sample;
}) {
  const { rep, business, code } = resolved;
  const live = resolved.audience === 'prospect' ? resolved : null;
  const held = live?.held;
  const booked = live?.booked;
  const offer = held ? null : resolved.offer;
  const later =
    live &&
    !held &&
    (sample?.moment ??
      (live.leadPage
        ? 'later'
        : offerMoment(offer, live.session.first_viewed_at, new Date().getTime()))) === 'later';
  const services = business?.services ?? [];
  const proof = resolved.showcase.items.filter((item) => exampleUrl(item.url));
  const first = firstName(rep.fullName);
  const role = [rep.title, business?.companyName].filter(Boolean).join(', ');
  const avatar = rep.photoUrl ? (
    // Rep photos can be hosted on any domain.
    // eslint-disable-next-line @next/next/no-img-element
    <img className={css.av} src={rep.photoUrl} alt="" referrerPolicy="no-referrer" />
  ) : (
    <div className={css.av} aria-hidden="true">
      {initials(rep.fullName)}
    </div>
  );
  const copy =
    offer && (sample || emailConfigured())
      ? offer.price && offer.example
        ? 'price and example'
        : offer.price
          ? 'price'
          : offer.example
            ? 'example'
            : offer.steps.length
              ? 'steps'
              : 'details'
      : null;
  const ask =
    !held &&
    !booked &&
    !(
      resolved.audience === 'owner' &&
      (resolved.unverified || (resolved.screenQr && !resolved.sessionId))
    ) &&
    !contactKnown &&
    !live?.asked &&
    !['dropped', 'replied'].includes(live?.session.followup_outcome ?? '') &&
    (!!copy || rep.contactForm.enabled);
  const receipt = booked && !held && (
    <p className={css.price} role="status">
      You’re booked in with {first}.
    </p>
  );
  const box = { code, first, copy, preview };
  const event = publicEventName(live?.eventName ?? null);
  const date = formatEventDate(live?.eventDate ?? live?.session.registered_at);
  const quote = live?.showcase.quote;
  const booking = booked ? null : parseBookingUrl(rep.bookingUrl);
  const contacts = contactLinks({
    phone: rep.callPhone,
    linkedinUrl: rep.linkedinUrl,
    website: later && offer ? null : business?.website,
  });
  const whatsapp = !rep.callPhone && whatsappHref(rep.whatsappPhone);
  const tiles = [
    {
      label: 'LinkedIn',
      href: contacts.find((l) => l.kind === 'linkedin')?.href,
      icon: (
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <rect x="3" y="3" width="18" height="18" rx="4" />
          <path d="M8 11v5M8 8v.01M12 16v-5M16 16v-3a2 2 0 0 0-4 0" />
        </svg>
      ),
    },
    whatsapp
      ? { label: 'WhatsApp', href: whatsapp, icon: <MessageCircle /> }
      : { label: 'Call', href: contacts.find((l) => l.kind === 'call')?.href, icon: <Phone /> },
    { label: 'Website', href: contacts.find((l) => l.kind === 'website')?.href, icon: <Globe /> },
  ].filter((t) => t.href);
  const links =
    tiles.length || later ? (
      <nav aria-label="Contact" className={css.three}>
        {tiles.map(({ label, href, icon }) =>
          preview ? (
            <button key={label} className={css.b} disabled>
              {icon}
              {label}
            </button>
          ) : (
            <SocialLink key={label} code={code} href={href!} linkedin={label === 'LinkedIn'}>
              {icon}
              {label}
            </SocialLink>
          ),
        )}
        {later &&
          (preview ? (
            <button disabled className={css.b}>
              <MessageCircle />
              {askLabel(first)}
            </button>
          ) : (
            <ChatWidget
              compact
              code={code}
              repFirstName={first}
              enabled={env.CHAT_ENABLED}
              opening="What would you like to know?"
              actions={availableActions(
                {
                  rep: {
                    booking_url: booked ? null : rep.bookingUrl,
                    linkedin_url: rep.linkedinUrl,
                  },
                },
                { emailEnabled: !!copy && ask },
              )}
            />
          ))}
      </nav>
    ) : null;
  const tile = offer?.example ? (
    <a
      className={css.demo}
      href={preview ? undefined : offer.example}
      target="_blank"
      rel="noopener noreferrer"
      aria-disabled={preview}
    >
      <span className={css.shot} aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
      <span>
        <b dir="auto">{sample?.exampleLabel ?? offer.headline}</b>
        <small>
          {[sample ? '2-minute example' : 'Try the example', sample?.tilePrice ?? offer.price]
            .filter(Boolean)
            .join(' · ')}
        </small>
      </span>
      <ChevronRight />
    </a>
  ) : offer?.price ? (
    <p className={css.price} dir="auto">
      {offer.price}
    </p>
  ) : null;
  return (
    <CtaChainProvider>
      <main className={css.app}>
        {later ? (
          <>
            <header className={css.me}>
              {avatar}
              <div>
                <b dir="auto">{rep.fullName}</b>
                {event && (
                  <small>
                    You met at <bdi>{event}</bdi>
                    {date && ', ' + date}
                  </small>
                )}
              </div>
              <a
                id={preview ? undefined : 'page-action-save-contact'}
                className={css.b}
                aria-disabled={preview}
                href={preview ? undefined : `/c/${code}/contact`}
              >
                <UserPlus />
                Save
              </a>
            </header>
            {receipt}
            <section className={css.hero}>
              <h1 dir="auto">
                {sample ? (
                  <>
                    Take lunch orders <mark>without picking up the phone</mark>
                  </>
                ) : offer ? (
                  <Headline text={offer.headline} />
                ) : (
                  business?.tagline || services[0] || role || rep.fullName
                )}
              </h1>
              {offer?.price && (
                <p dir="auto">
                  <b>{offer.price}</b>
                  {sample && ' ' + sample.benefit}
                </p>
              )}
            </section>
            {offer?.example && (
              <a
                className={css.b + ' ' + css.k}
                href={preview ? undefined : offer.example}
                aria-disabled={preview}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Play fill="currentColor" />
                {sample ? 'Try the 2-minute example' : 'Try the example'}
              </a>
            )}
            {!!offer?.steps.length && (
              <section className={css.card}>
                <h2>{sample?.stepsTitle ?? 'How it works'}</h2>
                <ol>
                  {offer.steps.map((step, i) => (
                    <li key={i}>
                      <i aria-hidden="true">0{i + 1}</i>
                      <span dir="auto">{step}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {!offer && services.length > (business?.tagline ? 0 : 1) && (
              <section className={css.card}>
                <h2>What {first} does</h2>
                <ul>
                  {services.slice(business?.tagline ? 0 : 1).map((service) => (
                    <li key={service} dir="auto">
                      {service}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {!offer && proof.length > 0 && (
              <section className={css.card}>
                <h2>Recent work</h2>
                <ul className={css.portfolio}>
                  {proof.map(({ id, title, url, takeaway }) => (
                    <li key={id}>
                      <a href={preview ? undefined : url} target="_blank" rel="noopener noreferrer">
                        {title || 'See the work'}
                      </a>
                      {takeaway && <p dir="auto">{takeaway}</p>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {quote?.quote.trim() &&
              quote.name?.trim() &&
              quote.company?.trim() &&
              !/^(anonymous|anon|unknown|n\/a|customer|client)$/i.test(quote.name.trim()) &&
              /\p{L}/u.test(quote.name) && (
                <blockquote className={css.card + ' ' + css.q} dir="auto">
                  “{quote.quote}”
                  <small>
                    {[quote.name, quote.role, quote.company].filter(Boolean).join(', ')}
                  </small>
                </blockquote>
              )}
            {ask && (
              <div id="page-action-email-page" tabIndex={-1}>
                <EmailBox {...box} />
              </div>
            )}
            {booking &&
              (preview ? (
                <button className={css.b} disabled>
                  Pick a time
                </button>
              ) : (
                <>
                  <div className={css.book}>
                    <BookMeetingAction
                      code={code}
                      link={booking}
                      variant="quiet"
                      label="Pick a time"
                    />
                  </div>
                  <Booking
                    link={booking}
                    sessionId={live.session.id}
                    prospectName={null}
                    preview={false}
                    first={first}
                    booked={false}
                  />
                </>
              ))}
            {links}
          </>
        ) : (
          <>
            <header className={css.big}>
              {avatar}
              <h1 dir="auto">{rep.fullName}</h1>
              {role && <p dir="auto">{role}</p>}
              {business?.tagline && (
                <p dir="auto" className={css.do}>
                  {business.tagline}
                </p>
              )}
            </header>
            {receipt}
            <StandActions
              {...box}
              initial={sample?.moment === 'saved'}
              ask={ask}
              links={links}
              tile={tile}
            />
          </>
        )}
        {!preview && live && !held && (
          <ProspectRequest code={code} first={first} channels={[]} canAsk={false} />
        )}
        {!preview &&
          (held ? (
            <HeldWatcher code={code} />
          ) : resolved.audience === 'owner' && resolved.sessionId ? (
            <HeldWatcher code={code} waitingFor={resolved.screenQr ? 'portfolio' : 'writing'} />
          ) : null)}
        <footer>
          <a href="/privacy">Privacy</a>
          {preview ? (
            <button disabled>Remove my details</button>
          ) : (
            <>
              {(resolved.audience === 'prospect' || resolved.sessionId) && (
                <VisitMark code={code} />
              )}
              <RemoveDetails compact code={code} />
            </>
          )}
        </footer>
      </main>
    </CtaChainProvider>
  );
}

function Headline({ text }: { text: string }) {
  const parts = text.split(/\s+/);
  const split = Math.floor(parts.length / 2);
  return (
    <>
      {parts.slice(0, split).join(' ')}
      {split > 0 ? ' ' : null}
      <mark>{parts.slice(split).join(' ')}</mark>
    </>
  );
}
