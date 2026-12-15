import type { Metadata } from 'next';
import Image from 'next/image';
import { ChevronDown } from 'lucide-react';
import { Hero } from '@/components/insignar/hero';
import { LandingReveals } from '@/components/insignar/landing-reveals';
import { PilotForm } from '@/components/insignar/pilot-form';
import { WorkflowDemo } from '@/components/insignar/workflow-demo';
import { faq, meta, pilot } from './copy';
import './insignar.css';

export const metadata: Metadata = {
  title: { absolute: 'INSIGNAR | B2B Introduction & Follow-Up Software' },
  description: meta.description,
  // The root layout is noindex (prospect pages are private); the landing is the one public page.
  robots: { index: true, follow: true },
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    siteName: 'INSIGNAR',
    title: meta.title,
    description: meta.description,
    url: '/',
    locale: 'en_GB',
  },
  twitter: { card: 'summary_large_image', title: meta.title, description: meta.description },
};

const siteUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '');

/** Entity markup only: no ratings, reviews or prices exist yet, so none are claimed. */
const jsonLd = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      name: 'INSIGNAR',
      ...(siteUrl ? { url: siteUrl, logo: `${siteUrl}/icon.png` } : {}),
    },
    {
      '@type': 'SoftwareApplication',
      name: 'INSIGNAR',
      applicationCategory: 'BusinessApplication',
      description: meta.description,
      ...(siteUrl ? { url: siteUrl } : {}),
    },
  ],
};

export default function InsignarPage() {
  return (
    <LandingReveals>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
      />
      <noscript>
        <style>{`.ins[data-m='pre'] .hero h1, .ins[data-m='pre'] .fi, .ins[data-m='pre'] .hchip, .ins[data-m='pre'] .hc { opacity: 1 !important; }`}</style>
      </noscript>

      <Hero />

      <WorkflowDemo />

      <section id="relevance" className="relevance" aria-labelledby="relevance-title">
        <div className="relevance-main">
          <div className="relevance-copy" data-reveal>
            <p className="relevance-label">Why relevance matters</p>
            <h2 id="relevance-title">Good conversations shouldn’t end with a generic follow-up.</h2>
            <p>
              Carry their challenge into the next conversation. Give them a useful first step and a
              reason to respond.
            </p>
            <a href="#page">See how INSIGNAR helps</a>
          </div>
          <figure className="relevance-stat" data-reveal>
            <p>
              <strong>73%</strong> of surveyed B2B buyers actively avoid suppliers that send
              irrelevant outreach.
            </p>
            <div className="relevance-meter" aria-hidden="true">
              <span />
            </div>
            <figcaption>
              Gartner, June 2025.{' '}
              <a href="https://www.gartner.com/en/newsroom/press-releases/2025-06-25-gartner-sales-survey-finds-61-percent-of-b2b-buyers-prefer-a-rep-free-buying-experience">
                Read the research
              </a>
              <small>Market research. Not an INSIGNAR result.</small>
            </figcaption>
          </figure>
        </div>
        <ul className="relevance-points" data-reveal>
          <li>
            <h3>Keep the context</h3>
            <p>Remember the challenge they shared.</p>
          </li>
          <li>
            <h3>Make the next step useful</h3>
            <p>Connect their problem to a practical first step.</p>
          </li>
          <li>
            <h3>Give them room to respond</h3>
            <p>A personal page they can revisit in their own time.</p>
          </li>
        </ul>
      </section>

      <section className="recipient-example" id="recipient" aria-labelledby="recipient-heading">
        <Image
          src="/insignar/recipient-example.webp"
          width={930}
          height={733}
          sizes="(max-width: 700px) 92vw, (max-width: 1320px) 51vw, 660px"
          alt="An INSIGNAR card beside a phone displaying Maya’s note to Daniel and a Book a call button."
          data-reveal
        />
        <div className="recipient-copy" data-reveal>
          <p className="recipient-label">The recipient experience</p>
          <h2 id="recipient-heading">A tap opens their personal page</h2>
          <p>
            Your prospect taps the card you gave them or scans its QR code to revisit your
            conversation and see the next step you suggest.
          </p>
          <details>
            <summary>
              Read the sample follow-up <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <article aria-label="Fictional follow-up for Daniel">
              <small>Prepared for Daniel · Example</small>
              <h3>About your onboarding handoffs</h3>
              <p>
                You mentioned that new clients repeat the same details. Let’s map one handoff
                together.
              </p>
              <p>
                Could we start with the handoff from sales to operations and see which details the
                team already has?
              </p>
              <p>Maya · Fieldwork</p>
            </article>
          </details>
        </div>
      </section>

      <section className="teams-section" id="teams" aria-labelledby="teams-heading">
        <div className="teams-layout">
          <div className="teams-copy" data-reveal>
            <h2 id="teams-heading">Who is INSIGNAR for?</h2>
            <p>For teams selling services that start with a conversation.</p>
            <dl>
              <div>
                <dt>Founders &amp; consultants</dt>
                <dd>
                  After a discovery call, send the client a page that captures their challenge and
                  suggests where to start.
                </dd>
              </div>
              <div>
                <dt>Agencies &amp; business development teams</dt>
                <dd>
                  Follow up on a prospect’s brief with a page that reflects their priorities and
                  proposes a first step.
                </dd>
              </div>
              <div>
                <dt>Event exhibitors</dt>
                <dd>Give promising prospects a page about what you discussed at your stand.</dd>
              </div>
            </dl>
          </div>
          <Image
            className="teams-photo"
            src="/insignar/teams-notebook.webp"
            width={576}
            height={822}
            sizes="(max-width: 700px) 92vw, 420px"
            alt=""
            data-reveal
          />
        </div>
      </section>

      <section className="landing-end" id="fit" aria-labelledby="fit-heading">
        <div className="end-layout fit-layout">
          <div className="end-copy" data-reveal>
            <h2 id="fit-heading">Where INSIGNAR fits</h2>
            <p>
              After a promising conversation, give your prospect a specific reason to pick it back
              up.
            </p>
          </div>
          <dl data-reveal>
            <div>
              <dt>Contact and event tools</dt>
              <dd>Capture who you met.</dd>
            </div>
            <div>
              <dt>Your CRM</dt>
              <dd>Keep a record of the relationship.</dd>
            </div>
            <div>
              <dt>INSIGNAR</dt>
              <dd>
                Turn your notes and research into a personal follow-up with a suggested next step.
              </dd>
            </div>
          </dl>
        </div>
      </section>

      <section className="landing-end pilot-section" id="pilot" aria-labelledby="pilot-heading">
        <div className="end-layout pilot-grid">
          <div className="end-copy" data-reveal>
            <h2 id="pilot-heading">Get early access</h2>
            <p>Try INSIGNAR on real conversations with your team in the private beta.</p>
            <ul className="offer" aria-label="What the pilot includes">
              {pilot.offer.map((o) => (
                <li key={o}>{o}</li>
              ))}
            </ul>
          </div>
          <PilotForm />
        </div>
      </section>

      <section id="faq" className="landing-end faq" aria-labelledby="faq-heading">
        <div className="end-layout">
          <h2 id="faq-heading" data-reveal>
            {faq.title}
          </h2>
          <div data-reveal>
            {faq.items.map((f) => (
              <details key={f.q}>
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </LandingReveals>
  );
}
