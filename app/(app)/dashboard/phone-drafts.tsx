'use client';

import { leadLabel } from '@/lib/domain/lead-label';

import { usePhone } from '../phone-shell';
import { draftStatus } from '@/lib/capture/phone-save';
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
  const phone = usePhone();
  const [local, setDrafts] = useState<ReturnType<typeof phoneDrafts>>([]);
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

  const saved = inline ? [] : (phone?.drafts ?? []);
  const drafts = local.filter((d) => !saved.some((item) => item.id === d.id));
  if (!drafts.length && !saved.length) return null;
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
    <details className={styles.folded}>
      <summary>On this phone · {drafts.length + saved.length}</summary>
      <div className={styles.foldedBody}>
        {saved.map((d) => {
          const content = (
            <span className={styles.todayIdentity}>
              <strong>
                <bdi>{leadLabel(d.fields)}</bdi>
              </strong>
              <span>{draftStatus(d, phone?.signIn)}</span>
            </span>
          );
          return d.lastError === 'photos_kept' ? (
            <Link
              prefetch={false}
              key={d.id}
              href={'/sessions/' + (d.joinedTo ?? d.id) + '/edit'}
              className={styles.todayRow}
            >
              {content}
            </Link>
          ) : (
            <button key={d.id} className={styles.todayRow} onClick={() => phone?.open(d, d)}>
              {content}
            </button>
          );
        })}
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
      </div>
    </details>
  );
}
