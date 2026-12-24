import Link from 'next/link';
import { TrustCard } from '@/app/trust-card';
import styles from '@/app/trust.module.css';
import { legalCompanyName } from '../trust-details';

export const metadata = { title: 'Draft terms of use' };

export default function TermsPage() {
  return (
    <TrustCard
      title="Terms of use"
      description={
        <>
          <strong>Draft for legal review.</strong> Registered company name{' '}
          {legalCompanyName ?? 'to be confirmed'}.
        </>
      }
    >
      <div className={styles.terms}>
        <section>
          <h2>Using INSIGNAR</h2>
          <p>
            INSIGNAR helps you record business introductions, share details through a card or link,
            and prepare follow-ups.
          </p>
        </section>
        <section>
          <h2>Your account</h2>
          <p>Keep your sign-in details private. Use an email address you control.</p>
        </section>
        <section>
          <h2>What you save and share</h2>
          <p>
            Only save or share details you have permission or another lawful basis to use. Ask
            before recording a conversation. Check AI-generated drafts before you send them.
          </p>
        </section>
        <section>
          <h2>Privacy and account removal</h2>
          <p>
            Read the{' '}
            <Link href="/privacy" className="underline underline-offset-2">
              privacy notice
            </Link>{' '}
            for how personal details are handled. You can request account removal under Settings,
            then Account and privacy.
          </p>
        </section>
      </div>
    </TrustCard>
  );
}
