import { FileText, Link2, Play } from 'lucide-react';
import type { Showcase, ShowcaseItem } from '@/lib/db/showcase';
import { hostnameOf } from '@/lib/profile/showcase';
import styles from './showcase.module.css';

const OPEN = { target: '_blank', rel: 'noopener noreferrer' } as const;

function CardLink({ item }: { item: ShowcaseItem }) {
  const Icon = item.kind === 'video' ? Play : item.kind === 'document' ? FileText : Link2;
  const meta =
    item.kind === 'video'
      ? `Video · ${hostnameOf(item.url)}`
      : item.kind === 'document'
        ? 'PDF · open'
        : hostnameOf(item.url);
  return (
    <a href={item.url} className={styles.card} {...OPEN}>
      <span
        className={`${styles.icon} ${item.kind === 'video' ? '' : styles.iconPlain}`}
        aria-hidden="true"
      >
        <Icon size={18} />
      </span>
      <span className={styles.cardBody}>
        <span className={styles.cardTitle}>{item.title}</span>
        <span className={styles.cardMeta}>{meta}</span>
      </span>
    </a>
  );
}

/**
 * The rep's showcase: a video, photos, a PDF, a link, and a customer quote. Every part
 * is optional, and with nothing to show this renders nothing at all. A server
 * component: no client JS. Videos open in a new tab; nothing is embedded.
 */
export function ProspectShowcase({ showcase }: { showcase: Showcase }) {
  const { items, quote } = showcase;
  if (items.length === 0 && !quote) return null;

  // Consecutive photos share one strip; each takeaway sits above what it describes.
  const blocks: Array<
    { type: 'card'; item: ShowcaseItem } | { type: 'photos'; items: ShowcaseItem[] }
  > = [];
  for (const item of items) {
    const last = blocks[blocks.length - 1];
    if (item.kind === 'photo') {
      if (last?.type === 'photos') last.items.push(item);
      else blocks.push({ type: 'photos', items: [item] });
    } else {
      blocks.push({ type: 'card', item });
    }
  }

  return (
    <section className={styles.section} aria-label="Showcase">
      <p className={styles.caption}>Showcase</p>

      {blocks.map((block) =>
        block.type === 'card' ? (
          <div key={block.item.id} className={styles.item}>
            {block.item.takeaway ? <p className={styles.takeaway}>{block.item.takeaway}</p> : null}
            <CardLink item={block.item} />
          </div>
        ) : (
          <div key={block.items[0]!.id} className={styles.item}>
            {block.items
              .filter((p) => p.takeaway)
              .map((p) => (
                <p key={p.id} className={styles.takeaway}>
                  {p.takeaway}
                </p>
              ))}
            <ul className={styles.strip}>
              {block.items.map((photo) => (
                <li key={photo.id}>
                  <a href={photo.url} aria-label={photo.title ?? 'Open photo'} {...OPEN}>
                    {/* A plain <img>: a file the rep uploaded to our own bucket. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={photo.url} alt={photo.title ?? ''} loading="lazy" decoding="async" />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ),
      )}

      {quote ? (
        <figure className={styles.quote}>
          <blockquote className={styles.quoteText}>&ldquo;{quote.quote}&rdquo;</blockquote>
          {quote.name || quote.role || quote.company ? (
            <figcaption className={styles.quoteBy}>
              {[quote.name, quote.role, quote.company].filter(Boolean).join(' · ')}
            </figcaption>
          ) : null}
        </figure>
      ) : null}
    </section>
  );
}
