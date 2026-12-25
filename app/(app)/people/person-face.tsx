'use client';

import { useState } from 'react';
import type { PeopleLead } from '@/lib/rep/people';
import { isTrustedPhoto, initialsOf } from '../sessions/[id]/edit/lead-photo';
import { tintOf } from '../tint';
import signal from '../signal.module.css';
import styles from './crm-table.module.css';

/** Decorative only. The adjacent name always identifies the contact. */
export function PersonFace({
  lead,
  compact = false,
}: {
  lead: Pick<PeopleLead, 'photoUrl' | 'name' | 'initials'>;
  compact?: boolean;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const url = lead.photoUrl;
  return (
    <span
      aria-hidden="true"
      className={compact ? styles.compactFace : signal.avatar}
      style={{ position: 'relative', overflow: 'hidden' }}
      data-tint={tintOf(lead.name)}
    >
      {url && failed !== url && isTrustedPhoto(url) ? (
        // eslint-disable-next-line @next/next/no-img-element -- avoid proxying and caching signed photos
        <img
          key={url}
          src={url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(url)}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
        />
      ) : (
        lead.initials || initialsOf(lead.name)
      )}
    </span>
  );
}
