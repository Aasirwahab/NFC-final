'use client';

import { useState } from 'react';
import styles from '../../../signal.module.css';

export function CopyLeadPage({ href }: { href: string }) {
  const [result, setResult] = useState<'copied' | 'manual' | null>(null);
  return (
    <div className="my-4">
      <button
        className={styles.primary}
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(href);
            setResult('copied');
          } catch {
            setResult('manual');
          }
        }}
      >
        Copy page link
      </button>
      {result === 'copied' && <p role="status">Link copied</p>}
      {result === 'manual' && (
        <input
          className="mt-2 w-full"
          aria-label="Page link"
          value={href}
          readOnly
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
    </div>
  );
}
