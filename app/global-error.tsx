'use client';

import { useEffect } from 'react';

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    void import('@/lib/http/browser-crash')
      .then(({ reportBrowserCrash }) => reportBrowserCrash(error))
      .catch(() => {});
  }, [error]);

  return (
    <html lang="en-GB">
      <body
        style={{
          margin: 0,
          fontFamily: 'system-ui, sans-serif',
          background: '#f6f3ec',
          color: '#161616',
        }}
      >
        <title>Page could not load · INSIGNAR</title>
        <main style={{ maxWidth: '32rem', margin: '12vh auto', padding: '1.5rem' }}>
          <p>INSIGNAR</p>
          <h1>This page could not load.</h1>
          <button type="button" onClick={retry}>
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
