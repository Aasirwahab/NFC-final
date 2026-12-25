'use client';

import { useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { CardPreview } from '../card-preview';
import { ProfileForm } from '../settings-forms';
import styles from '../../signal.module.css';

export function CardEditor({
  profile,
  business,
  website,
  live = false,
  children,
}: {
  live?: boolean;
  website: string;
  profile: ComponentProps<typeof ProfileForm>['profile'];
  business: { company_name: string; logo_url: string | null } | null;
  /** The public profile check, under More with the preview. */
  children?: ReactNode;
}) {
  const [draft, setDraft] = useState({
    full_name: profile?.full_name ?? '',
    title: profile?.title ?? '',
    company_name: business?.company_name ?? '',
    phone: profile?.phone ?? '',
    contact_email: profile?.contact_email ?? '',
    linkedin_url: profile?.linkedin_url ?? '',
    booking_url: profile?.booking_url ?? '',
  });

  function updatePreview(event: FormEvent<HTMLDivElement>) {
    const field = event.target;
    if (field instanceof HTMLInputElement && Object.hasOwn(draft, field.name)) {
      setDraft((current) => ({ ...current, [field.name]: field.value }));
    }
  }

  const contact = (
    [
      ['Phone', draft.phone],
      ['Email', draft.contact_email],
      ['LinkedIn', draft.linkedin_url],
      ['Booking', draft.booking_url],
    ] as const
  ).filter(([, value]) => value.trim());

  return (
    <div className={styles.signalScreen} onInput={updatePreview}>
      <ProfileForm profile={profile} business={business} website={website}>
        <details className={styles.folded}>
          <summary>
            Card preview{' '}
            {live ? (
              <span className={styles.label} data-status="Live">
                Card live
              </span>
            ) : null}
          </summary>
          <div className={styles.foldedBody}>
            <CardPreview
              name={draft.full_name}
              title={draft.title}
              company={draft.company_name}
              photoUrl={profile?.photo_url}
              logoUrl={business?.logo_url}
            >
              {contact.length ? (
                <dl className="mt-3 grid gap-2">
                  {contact.map(([label, value]) => (
                    <div key={label}>
                      <dt className={styles.label}>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </CardPreview>
          </div>
        </details>
        {children}
      </ProfileForm>
    </div>
  );
}
