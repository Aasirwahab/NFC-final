'use client';
import { useState } from 'react';
import { usePhone } from '../../../phone-shell';
import { offlineStore, type KeptPhoto } from '@/lib/offline/store';
import { storageMessage } from '@/lib/capture/phone-save';
import s from './session.module.css';

export function KeptPhotos({
  id,
  read,
  onUsed,
}: {
  id: string;
  /** The phone copy moved on: its new revision, or nothing left on the phone. */
  onUsed: (revision: number | undefined, serverRevision: number) => void;
  read: (photo: KeptPhoto) => Promise<boolean | undefined>;
}) {
  const phone = usePhone();
  const entry = phone?.drafts.find(
    (d) => (d.joinedTo ?? d.id) === id && d.lastError === 'photos_kept',
  );
  const [busy, wait] = useState(false),
    [error, show] = useState('');
  if (!entry || !phone) return null;
  async function discard() {
    if (!entry || !phone) return;
    wait(true);
    try {
      if (!(await offlineStore.remove(entry.owner, entry.id, entry.revision)))
        show('Draft changed. Reopen it before saving.');
      else if (!entry.joinedTo) onUsed(undefined, entry.serverRevision);
      phone.refresh();
    } catch (e) {
      show(storageMessage(e));
    } finally {
      wait(false);
    }
  }
  return (
    <section className={s.panel}>
      {entry.photos.map((photo, i) => (
        <button
          key={i}
          disabled={busy}
          className={s.pill}
          onClick={async () => {
            if (!navigator.onLine) {
              show("No signal. We'll keep the photo.");
              return;
            }
            show('');
            wait(true);
            try {
              if (await read(photo)) {
                if (!(await offlineStore.consumePhoto(entry.owner, entry.id, entry.revision, i)))
                  show('Draft changed. Reopen it before saving.');
                else if (!entry.joinedTo)
                  onUsed(
                    entry.photos.length > 1 ? entry.revision + 1 : undefined,
                    entry.serverRevision,
                  );
                phone.refresh();
              }
            } catch (error) {
              show(storageMessage(error));
            } finally {
              wait(false);
            }
          }}
        >
          Read card{entry.photos.length > 1 ? ' ' + (i + 1) : ''}
        </button>
      ))}
      <button className={s.pill} disabled={busy} onClick={discard}>
        {entry.photos.length > 1 ? 'Discard photos' : 'Discard photo'}
      </button>
      {error && <p role="status">{error}</p>}
    </section>
  );
}
