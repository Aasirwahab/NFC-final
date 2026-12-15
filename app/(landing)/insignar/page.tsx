import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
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
          <h2 id="recipient-heading">A tap opens their personal page</h2>
          <Link className="recipient-link" href="/sample-follow-up" prefetch={false}>
            Open the sample page <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </div>
      </section>

      <section className="relevance-band dark" id="relevance" aria-labelledby="relevance-title">
        <div className="wrap">
          <h2 id="relevance-title">Good conversations shouldn’t end with a generic follow-up.</h2>
        </div>
      </section>

      <section className="teams-section" id="teams" aria-labelledby="teams-heading">
        <div className="teams-layout">
          <div className="teams-copy" data-reveal>
            <h2 id="teams-heading">Who is INSIGNAR for?</h2>
            <dl>
              <div>
                <dt>Event exhibitors</dt>
                <dd>Pick up where you left off at your stand.</dd>
              </div>
              <div>
                <dt>Founders &amp; consultants</dt>
                <dd>Give discovery calls a practical next step.</dd>
              </div>
              <div>
                <dt>Agencies &amp; business development teams</dt>
                <dd>Follow up with a page tailored to their brief.</dd>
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
