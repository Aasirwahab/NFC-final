'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { FileText, Link2 } from 'lucide-react';
import { Input } from '@/components/ui/field';
import type { ShowcaseItem } from '@/lib/db/showcase';
import { apiSend, apiUpload } from '@/lib/http/client';
import { hostnameOf, MAX_ITEMS, MAX_PDF_BYTES } from '@/lib/profile/showcase';
import { withHttps } from '@/lib/rep/onboarding';
import { showcaseMessage } from '../showcase-form';
import styles from './portfolio.module.css';

/** One link or PDF, added in a tap or two. Titles, order, photos and quotes are under More. */
export function QuickProof({ items }: { items: ShowcaseItem[] }) {
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const full = items.length >= MAX_ITEMS;

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
      setOpen(false);
      router.refresh();
    } catch (caught) {
      setError(showcaseMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.proof}>
      {items.length ? (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <a href="#showcase">
                <bdi>{item.title ?? (item.kind === 'photo' ? 'Photo' : hostnameOf(item.url))}</bdi>
                <small>{item.kind === 'document' ? 'PDF' : item.kind}</small>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {full ? null : (
        <div className={styles.addProof}>
          <button type="button" disabled={busy} aria-expanded={open} onClick={() => setOpen(!open)}>
            <Link2 size={18} aria-hidden="true" /> Add a link
          </button>
          <button type="button" disabled={busy} onClick={() => file.current?.click()}>
            <FileText size={18} aria-hidden="true" /> {busy ? 'Adding…' : 'Add a PDF'}
          </button>
        </div>
      )}
      {open ? (
        <form
          className={styles.linkForm}
          onSubmit={(event) => {
            event.preventDefault();
            const url = withHttps(String(new FormData(event.currentTarget).get('url') ?? ''));
            void run(() =>
              apiSend('/api/profile/showcase/link', 'POST', {
                kind: 'link',
                url,
                title: hostnameOf(url) || 'Link',
              }),
            );
          }}
        >
          <Input
            name="url"
            required
            autoFocus
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            maxLength={2048}
            placeholder="acme.com/case-study"
            aria-label="Link to your work"
          />
          <button type="submit" disabled={busy}>
            Add
          </button>
        </form>
      ) : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <input
        ref={file}
        type="file"
        accept="application/pdf"
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose a PDF"
        onChange={(event) => {
          const pdf = event.target.files?.[0];
          event.target.value = '';
          if (!pdf) return;
          if (pdf.size > MAX_PDF_BYTES) {
            setError('That file is too big. PDFs up to 4 MB.');
            return;
          }
          const title = pdf.name.replace(/\.pdf$/i, '').slice(0, 120) || 'Case study';
          void run(() =>
            apiUpload(
              `/api/profile/showcase/upload?title=${encodeURIComponent(title)}`,
              new Blob([pdf], { type: 'application/pdf' }),
            ),
          );
        }}
      />
    </div>
  );
}
