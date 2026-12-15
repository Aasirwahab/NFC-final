import Link from 'next/link';
import { parseContactForm } from '@/lib/domain/contact-form';
import { publicProfileCheck } from '@/lib/domain/public-profile';
import { getBusinessProfile, getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { ContactFormEditor } from '../settings-forms';
import { SetupHeading } from '../setup-elements';
import { CardEditor } from './card-editor';
import styles from '../../signal.module.css';

export const metadata = { title: 'Public card' };
export const dynamic = 'force-dynamic';

export default async function PublicCardPage() {
  const { userId } = await requireRep();
  const [profile, business] = await Promise.all([getProfile(userId), getBusinessProfile(userId)]);
  const fields = publicProfileCheck(profile, business);

  return (
    <div className={`${styles.signalScreen} ${styles.signalForms}`}>
      <SetupHeading>Public card</SetupHeading>
      <CardEditor profile={profile} business={business} />
      <ContactFormEditor
        config={parseContactForm(profile?.contact_form)}
        first={profile?.full_name.trim().split(/\s+/)[0] || 'you'}
      />
      <section className={styles.tile} aria-labelledby="public-profile-heading">
        <h2 id="public-profile-heading" className={styles.label}>
          Public profile check
        </h2>
        <p className="mt-2">
          {fields.filter((field) => field.present).length} of {fields.length} details added
        </p>
        <ul>
          {fields.map((field) => (
            <li key={field.label}>
              <Link className={styles.editorLink} href={field.href}>
                {field.label}
                <span className={styles.label}>{field.present ? 'Added' : 'Missing'}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
