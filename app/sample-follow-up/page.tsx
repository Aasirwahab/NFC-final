import type { Metadata } from 'next';
import Link from 'next/link';
import Image from 'next/image';
import { prospectFonts } from '@/app/c/[code]/fonts';
import { OfferPage } from '@/app/c/[code]/offer-page';
import { example } from './example';
import styles from '@/app/ui-slice.module.css';

import {
  sampleConversation,
  sampleEvent,
  sampleNote,
  sampleSteps,
} from '@/components/insignar/sample-steps';

export const metadata: Metadata = {
  title: 'Sample follow-up',
  robots: { index: false, follow: false },
};

const recipientPath = '/sample-follow-up';

export default async function SampleFollowUpPage({ searchParams }: PageProps<'/sample-follow-up'>) {
  const { step, moment } = await searchParams;
  const stepIndex = sampleSteps.findIndex(({ id }) => id === step);
  const current = sampleSteps[stepIndex];
  const next = sampleSteps[stepIndex + 1];

  return (
    <div
      className={
        current
          ? `${styles.surface} ${styles.publicPage} ${styles.prospectPage} ${prospectFonts}`
          : `${prospectFonts} mx-auto max-w-[430px] bg-white`
      }
    >
      <nav
        aria-label="Sample page navigation"
        className="text-ink-3 border-line flex min-h-11 flex-wrap items-center justify-between gap-x-4 border-b px-3 text-sm"
      >
        <a href="/#recipient" className="text-ink underline underline-offset-4">
          Back to INSIGNAR
        </a>
        <span>{current ? 'Sample workflow' : 'Sample page'}</span>
      </nav>
      <nav
        className="border-line flex flex-wrap justify-center gap-x-3 border-b text-sm"
        aria-label="Sample steps"
      >
        {sampleSteps.map(({ id, label }) => (
          <Link
            key={id}
            href={`${recipientPath}?step=${id}`}
            aria-current={current?.id === id ? 'page' : undefined}
            className="text-ink-2 flex min-h-11 min-w-11 items-center justify-center border-b-2 border-transparent text-center aria-[current=page]:border-current aria-[current=page]:font-semibold"
          >
            {label}
          </Link>
        ))}
        <Link
          href={recipientPath}
          aria-current={current ? undefined : 'page'}
          className="text-ink-2 flex min-h-11 min-w-11 items-center justify-center border-b-2 border-transparent text-center aria-[current=page]:border-current aria-[current=page]:font-semibold"
        >
          Recipient
        </Link>
      </nav>
      {current ? (
        <main className="pt-8">
          <p className="text-ink-3 text-sm">Daniel · Northwind</p>
          <h1 className="text-ink my-3 text-2xl font-semibold">{current.label}</h1>
          <div className="bg-surface border-line space-y-3 rounded-xl border p-4">
            {current.id === 'capture' && (
              <>
                <h2 className="font-semibold">Conversation note</h2>
                <blockquote>“{sampleConversation}”</blockquote>
                <p className="text-ink-3 text-sm">Met at {sampleEvent}</p>
              </>
            )}
            {current.id === 'research' && (
              <>
                <h2 className="font-semibold">About them</h2>
                <dl className="space-y-2">
                  <div>
                    <dt className="text-ink-3 text-sm">Role</dt>
                    <dd>Head of Operations at Northwind</dd>
                  </div>
                  <div>
                    <dt className="text-ink-3 text-sm">Company context</dt>
                    <dd>Sales hands new clients over to a separate onboarding team.</dd>
                  </div>
                </dl>
              </>
            )}
            {current.id === 'prepare' && (
              <>
                <h2 className="font-semibold">Draft for Maya to review</h2>
                {sampleNote.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </>
            )}
            {current.id === 'share' && (
              <>
                <Image
                  src="/insignar/card-back.svg"
                  width={364}
                  height={244}
                  alt="Back of an INSIGNAR card with its tap area and QR code"
                  className="mx-auto h-auto w-full max-w-60"
                />
                <p>Daniel opens his page by tapping the card or scanning its QR code.</p>
              </>
            )}
          </div>
          <Link
            className="text-ink mt-4 inline-flex min-h-11 items-center font-medium underline underline-offset-4"
            href={next ? `${recipientPath}?step=${next.id}` : recipientPath}
          >
            {next ? `Continue to ${next.label.toLowerCase()}` : 'Open sample page'}
          </Link>
        </main>
      ) : (
        <>
          <nav className="flex justify-around text-sm" aria-label="Sample screens">
            {(['stand', 'saved', 'later'] as const).map((id, i) => (
              <a key={id} className="py-3 underline" href={`/sample-follow-up?moment=${id}`}>
                {['At the stand', 'After Save', 'Later'][i]}
              </a>
            ))}
          </nav>
          <OfferPage
            key={String(moment)}
            resolved={example}
            preview
            sample={{
              moment: moment === 'stand' || moment === 'saved' ? moment : 'later',
              exampleLabel: 'See a diner order at lunch',
              stepsTitle: 'How an order reaches you',
              tilePrice: 'from £49 a month',
              benefit: 'Your team keeps serving tables.',
            }}
          />
        </>
      )}
    </div>
  );
}
