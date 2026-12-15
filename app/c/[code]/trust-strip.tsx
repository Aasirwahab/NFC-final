import { Globe, Lock } from 'lucide-react';
import Link from 'next/link';
import styles from '@/app/ui-slice.module.css';
import { trustItems } from '@/lib/landing/cta';

/**
 * Reassurance built only from facts: your details stay with the rep, the real privacy
 * page, and the rep's own website when they set one. No ratings, logos, counts or
 * certifications, ever: the strip has nothing to show unless the data is real.
 */
export function TrustStrip({
  first,
  website,
}: {
  first: string;
  website: string | null | undefined;
}) {
  return (
    <ul className={styles.trustStrip} aria-label="About your privacy">
      {trustItems({ first, website }).map((item) => (
        <li key={item.kind}>
          {item.kind === 'private' ? (
            <>
              <Lock aria-hidden="true" className="h-4 w-4" />
              <span>{item.text}</span>
            </>
          ) : item.kind === 'privacy' ? (
            <Link href={item.href}>{item.text}</Link>
          ) : (
            <a href={item.href} target="_blank" rel="noopener noreferrer">
              <Globe aria-hidden="true" className="h-4 w-4" />
              {item.text}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}
