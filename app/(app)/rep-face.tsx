'use client';

import { useState, type ReactNode } from 'react';
import { initialsOf } from './sessions/[id]/edit/lead-photo';
import styles from './signal.module.css';

/** The rep's own photo, else initials, else the fallback. Decorative: the control has the name. */
export function RepFace({
  name,
  photoUrl,
  fallback = null,
}: {
  name?: string | null;
  photoUrl?: string | null;
  fallback?: ReactNode;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const show = photoUrl && failed !== photoUrl;
  if (!show && !name?.trim()) return fallback;
  return (
    <span aria-hidden="true" className={styles.repFace} data-tint={show ? undefined : 0}>
      {show ? (
        // eslint-disable-next-line @next/next/no-img-element -- The stored crop is already small.
        <img
          key={photoUrl}
          src={photoUrl}
          alt=""
          referrerPolicy="no-referrer"
          // A photo that failed before hydration never fires onError.
          ref={(img) => {
            if (img?.complete && !img.naturalWidth) setFailed(photoUrl);
          }}
          onError={() => setFailed(photoUrl)}
        />
      ) : (
        initialsOf(name ?? '')
      )}
    </span>
  );
}
