'use client';

import { useState } from 'react';

/** T-088: the LinkedIn photo, rep only. LinkedIn image links expire, so a failed load hides it. */
export function LeadPhoto({ url, name }: { url: string; name: string }) {
  const [failed, setFailed] = useState(false);
  // Re-check at render: only an https image link may reach <img>.
  const safe = (() => {
    try {
      return new URL(url).protocol === 'https:';
    } catch {
      return false;
    }
  })();
  if (failed || !safe) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- remote, expiring URL; next/image would proxy and cache it
    <img
      src={url}
      alt={`LinkedIn photo of ${name}`}
      width={48}
      height={48}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="size-12 shrink-0 rounded-full object-cover"
    />
  );
}
