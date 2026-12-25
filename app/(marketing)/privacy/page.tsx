import { env } from '@/lib/env';
import { CONTACT_EMAIL, legalCompanyName } from '../trust-details';

export const metadata = {
  title: 'Privacy notice',
  description: 'What INSIGNAR collects, why, and how to have it deleted.',
};

/**
 * The privacy notice (§23). A real page: what is collected, why, who processes
 * it, how long it is kept, how to object or request deletion.
 *
 * TWO THINGS MUST BE SETTLED BEFORE THIS GOES LIVE (both flagged in the spec):
 *
 *   1. §23 says plainly that this is not legal advice and that the wording should
 *      be checked by someone qualified before the product is sold. The placeholders
 *      below marked TODO are the facts only Zaid can supply.
 *   2. The retention period is an open decision (§28). Twelve months from last
 *      activity is the spec's defensible default and is what is written here; the
 *      Phase 7's purge duration must match the final approved number.
 */

/** Pilot requests are purged on a fixed 12 months (purge_expired_sessions), not RETENTION_MONTHS. */
const PILOT_RETENTION = 'after 12 months with no activity on it';

function months(n: number): string {
  return n === 1 ? '1 month' : `${n} months`;
}

export default function PrivacyPage() {
  const retention = `${months(env.RETENTION_MONTHS)} from the last activity on your record`;
  const controller = legalCompanyName ?? 'INSIGNAR (registered company name to be confirmed)';
  return (
    <article className="max-w-xl">
      <h1 className="font-display text-ink text-3xl font-bold tracking-tight">Privacy notice</h1>
      <p className="text-ink-3 mt-2 text-sm">Last updated 24 December 2026</p>

      <p className="text-ink-2 mt-5 text-lg">
        If you tapped one of our cards, this page explains what we hold about you and how to have it
        removed.
      </p>

      <Section title="Setting up your page">
        <p>
          We keep setup answers from a website or an AI you choose as private drafts until you
          approve them. We save unfinished edits on this device so you can return. A private agent
          link lets anyone with it read setup fields and suggest changes for up to 30 minutes. You
          can cancel it. Your AI provider handles what you share under its own privacy terms. Please
          leave out sensitive details and other people’s information.
        </p>
      </Section>
      <Section title="Who is responsible">
        <p>
          {controller} is the data controller for the information described here. You can reach us
          at{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} className="text-accent underline underline-offset-2">
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </Section>

      <Section title="If you request a pilot">
        <p>
          The form on our website collects your name, work email, company and, optionally, team
          size. We use it only to reply to your request. If it is not approved, we delete it{' '}
          {PILOT_RETENTION}. Once a request is approved and you have an account, we keep the record
          for as long as that access is active, then delete it when the access ends. You can ask us
          to delete it at any time using the address above.
        </p>
      </Section>

      <Section title="What we collect">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Your name and the company you work for.</li>
          <li>The business problem you described in conversation.</li>
          <li>A short note the person you met wrote to remember the conversation by.</li>
          <li>Your LinkedIn profile or email address, if you shared one.</li>
          <li>
            A work email address, if a finder returned one that matches your name and company.
          </li>
          <li>Publicly available information about your company, gathered from its website.</li>
          <li>
            A link to your public LinkedIn profile and your company website, if the person you met
            looked them up (see &ldquo;Where it comes from&rdquo;).
          </li>
          <li>
            Card opens, booking and LinkedIn link taps, and anything you typed into the chat or
            booking form.
          </li>
          {env.RIGHT_MOMENT_ENABLED ? (
            <li>
              The person who shared your page can see when it is opened again and when booking is
              opened.
            </li>
          ) : null}
          <li>
            The person you met can see feedback you submit. If you choose to share time on the page,
            they can see when it was visible for 30 seconds and two minutes. Turn sharing off to
            stop future updates.
          </li>
        </ul>
        <p>
          Opening a card does not by itself tell us who opened it. We use the network address and
          browser information to filter repeat and automated activity, and to estimate your local
          time for the greeting on the page.
        </p>
      </Section>

      <Section title="Where it comes from">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>The conversation.</strong> The person you met may type a note, record a short
            spoken recap, or, if you agreed, record the conversation itself. A speech provider turns
            recordings into text, and a language model can suggest which fields to fill in. We ask
            the providers for no retention and no training, and INSIGNAR does not keep the audio.
          </li>
          <li>
            <strong>A public web search.</strong> They may have searched the web for your name and
            company to find your public LinkedIn link and company website, and chose which result
            was you.
          </li>
          <li>
            <strong>Your public LinkedIn profile.</strong> When the person you met saves your
            LinkedIn link, a data provider (Apify) may read your public profile, including your
            name, headline, roles, employers, country and photo, before they confirm it is you. Only
            that person sees it, never your page. Matching professional details can shape the
            message we write for them. If they choose &ldquo;Not them? Remove&rdquo;, the saved
            profile details for that lead are cleared.
          </li>
          {/* Legal review before enabling the finder, including source notice and the provider's independent use. */}
          <li>
            <strong>A work email finder.</strong> If you did not share an email address, we may give
            Anymail Finder your name and company website to look for a matching work email. A found
            address comes from the finder&rsquo;s records and checks on your company&rsquo;s email
            domain. We show it to the person you met so they can check it. They can remove it if it
            is wrong.
          </li>
          <li>
            <strong>Your company&rsquo;s own website</strong>, for facts about what it does.
          </li>
        </ul>
        <p>
          If a lookup picked the wrong person or company, press <strong>Remove my details</strong>{' '}
          or email us and it will be deleted.
        </p>
      </Section>

      <Section title="Why we are allowed to hold it">
        <p>
          Our lawful basis is legitimate interests: following up a business conversation you took
          part in, with business contact information, in a business context. We have carried out a
          balancing assessment and keep it on file. You can object at any time — see below.
        </p>
      </Section>

      <Section title="Who else processes it">
        <p>We use a small number of service providers to run INSIGNAR:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Hosting and application delivery</li>
          <li>Database and authentication</li>
          <li>A language model provider, which generates the message text</li>
          <li>A data provider that reads public LinkedIn profiles, only if your link was added</li>
          <li>
            Anymail Finder, when we look for a work email. It may keep email addresses it finds for
            its own use and is responsible for how it handles that information.
          </li>
          <li>Transactional email, only when you ask us to send you something</li>
          <li>Calendar booking, only if you book a meeting</li>
          <li>
            The rep’s HubSpot account, if they connect it. HubSpot receives business contact details
            and a meeting note with the event, date, selected topics, agreed next step and follow-up
            status. Copies already in HubSpot stay there after removal from INSIGNAR.
          </li>
        </ul>
        <p>
          {/* §23: the sub-processor list is needed for the notice now and for customer DPAs later. */}
          We keep a current list of these providers and will send it to you on request.
        </p>
      </Section>

      <Section title="How long we keep it">
        <p>
          {retention}, after which it is deleted automatically. Records connected to a booked
          meeting or an ongoing commercial relationship are kept for as long as that relationship
          lasts.
        </p>
      </Section>

      <Section title="Your rights">
        <p id="remove-details">
          The quickest way to delete it: open your card page and press{' '}
          <strong>Remove my details</strong> at the bottom. It hides your page at once and
          permanently deletes the record after seven days (we tell the person who gave you the card,
          who can restore it within that time if you asked by mistake). If you have already sent us
          details from that page in the same browser, it deletes them straight away.
        </p>
        <p>
          You can also ask us to give you a copy of everything we hold about you, correct it, delete
          it, or stop using it altogether. Email{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} className="text-accent underline underline-offset-2">
            {CONTACT_EMAIL}
          </a>{' '}
          and we will act on it — there is no form to fill in and no account to create.
        </p>
        <p>
          If you are not satisfied with how we handle it, you can complain to the Information
          Commissioner&rsquo;s Office at{' '}
          <a
            href="https://ico.org.uk"
            className="text-accent underline underline-offset-2"
            rel="noopener noreferrer"
          >
            ico.org.uk
          </a>
          .
        </p>
      </Section>

      <Section title="If you request early access">
        <p>
          Early access is requested through the same form, so the details above apply: your name,
          work email and company, and team size if you give it. We use them only to contact you
          about early access and to choose the founding group.
        </p>
        <p>
          To have your request deleted, email{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} className="text-accent underline underline-offset-2">
            {CONTACT_EMAIL}
          </a>{' '}
          and we will remove it.
        </p>
      </Section>

      <Section title="What we do not do">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>We do not add you to a marketing list.</li>
          <li>We do not email you unless you asked us to.</li>
          <li>We do not sell your information to anyone.</li>
          <li>We do not track you across other websites.</li>
        </ul>
      </Section>
    </article>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-line-soft mt-8 border-t pt-6">
      <h2 className="font-display text-ink text-lg font-semibold tracking-tight">{title}</h2>
      <div className="text-ink-2 mt-2 flex flex-col gap-3 text-[15px] leading-relaxed">
        {children}
      </div>
    </section>
  );
}
