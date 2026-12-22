'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { captureDraftKey, draftExpired } from '@/lib/capture/draft';
import { tabHref } from '@/lib/domain/lead-tabs';
import styles from '../signal.module.css';

type DraftLead = { id: string; name: string | null };

export function phoneDrafts(leads: DraftLead[], read: (key: string) => string | null, now: number) {
  return leads.flatMap(({ id, name }) => {
    try {
      const raw = read(captureDraftKey(id));
      if (!raw) return [];
      const stored: unknown = JSON.parse(raw);
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return [];
      const draft = stored as Record<string, unknown>;
      if (draftExpired(draft, now)) return [];
      const fields = 'fields' in draft ? draft.fields : draft;
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return [];
      if (!Object.keys(fields).some((key) => key !== 'savedAt')) return [];
      const draftName = 'name' in fields && typeof fields.name === 'string' ? fields.name : name;
      return [{ id, name: draftName?.trim() || 'No name yet' }];
    } catch {
      return [];
    }
  });
}

export function PhoneDrafts({ leads, inline = false }: { leads: DraftLead[]; inline?: boolean }) {
  const [drafts, setDrafts] = useState<ReturnType<typeof phoneDrafts>>([]);
  useEffect(() => {
    const read = () =>
      setDrafts(phoneDrafts(leads, (key) => window.localStorage.getItem(key), Date.now()));
    read();
    window.addEventListener('pageshow', read);
    window.addEventListener('storage', read);
    return () => {
      window.removeEventListener('pageshow', read);
      window.removeEventListener('storage', read);
    };
  }, [leads]);

  if (!drafts.length) return null;
  if (inline) {
    return drafts.map(({ id, name }) => (
      <Link key={id} href={tabHref(id, 'details')}>
        Draft still on this phone
        {leads[0]?.name?.trim() && name !== leads[0].name.trim() ? (
          <>
            {' '}
            · <bdi>{name}</bdi>
          </>
        ) : null}
      </Link>
    ));
  }
  return (
    <section className={styles.leadGroup} aria-labelledby="today-phone-drafts">
      <div className={styles.sectionHead}>
        <h2 id="today-phone-drafts" className={styles.label}>
          Drafts still on this phone
        </h2>
      </div>
      {drafts.map(({ id, name }) => (
        <Link key={id} href={tabHref(id, 'details')} className={styles.todayRow}>
          <span className={styles.todayIdentity}>
            <strong>
              <bdi>{name}</bdi>
            </strong>
            <span>Not saved yet</span>
          </span>
        </Link>
      ))}
    </section>
  );
}
