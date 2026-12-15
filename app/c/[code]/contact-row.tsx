import { Globe, Link2, Mail, Phone } from 'lucide-react';
import styles from '@/app/ui-slice.module.css';
import type { ContactLink } from '@/lib/landing/contact-links';

const ICONS = { call: Phone, email: Mail, linkedin: Link2, website: Globe } as const;

/**
 * The rep's direct contact: outlined pills, one per value that exists and validates.
 * No links, no row. `portfolio` is the 4-up row; the default is the quiet one under the CTA.
 */
export function ContactRow({
  links,
  variant = 'quiet',
}: {
  links: ContactLink[];
  variant?: 'quiet' | 'portfolio';
}) {
  if (links.length === 0) return null;
  return (
    <nav className={styles.contactRow} data-variant={variant} aria-label="Contact directly">
      {links.map(({ kind, label, href }) => {
        const Icon = ICONS[kind];
        const external = kind === 'linkedin' || kind === 'website';
        return (
          <a
            key={kind}
            href={href}
            {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          >
            <Icon aria-hidden="true" className="h-4 w-4" />
            {label}
          </a>
        );
      })}
    </nav>
  );
}
