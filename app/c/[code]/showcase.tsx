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

const KIND_LABEL = { video: 'Video', photo: 'Photos', document: 'PDF', link: 'Links' } as const;

/** What is inside, for the closed row: "Video, photos, a customer quote". */
export function showcaseSummary({ items, quote }: Showcase): string {
  const kinds = [...new Set(items.map((item) => KIND_LABEL[item.kind]))];
  const text = [...kinds, ...(quote ? ['Customer quote'] : [])].join(', ');
  return text.charAt(0) + text.slice(1).replaceAll(/\b(?!PDF)[A-Z]/g, (c) => c.toLowerCase());
}

/** The rep's public business details, as already shown elsewhere on the page. */
export type ShowcaseBusiness = {
  companyName: string;
  services: string[];
  /** A checked public website href; shown as its hostname only, never linked twice. */
  website: string | null;
};

/** What the no-showcase fallback would show: up to three services and a hostname. */
export function businessFallback(business: ShowcaseBusiness | null | undefined) {
  const name = business?.companyName?.trim();
  if (!business || !name) return null;
  const services = [...new Set(business.services.map((s) => s.trim()).filter(Boolean))].slice(0, 3);
  const host = business.website ? hostnameOf(business.website) : '';
  if (services.length === 0 && !host) return null;
  return { name, services, host };
}

/** Public context used only to order published items: the rep's chosen topics and public services. */
export type ShowcaseRelevance = {
  topics: string[];
  services: string[];
};

const wordsOf = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 3),
  );

/**
 * Published items, most relevant first. Scores only the item's own public title and
 * takeaway against the chosen topics (weight 2) and public services (weight 1). Ties keep
 * the rep's order; every item is kept, and a repeated id or URL is shown once.
 */
export function rankShowcaseItems(
  items: ShowcaseItem[],
  relevance?: ShowcaseRelevance | null,
): ShowcaseItem[] {
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const unique = items.filter((item) => {
    if (seenIds.has(item.id) || seenUrls.has(item.url)) return false;
    seenIds.add(item.id);
    seenUrls.add(item.url);
    return true;
  });
  const topicWords = wordsOf((relevance?.topics ?? []).join(' '));
  const serviceWords = wordsOf((relevance?.services ?? []).join(' '));
  if (topicWords.size === 0 && serviceWords.size === 0) return unique;
  const score = (item: ShowcaseItem) => {
    let total = 0;
    for (const w of wordsOf(`${item.title ?? ''} ${item.takeaway ?? ''}`)) {
      if (topicWords.has(w)) total += 2;
      else if (serviceWords.has(w)) total += 1;
    }
    return total;
  };
  return unique
    .map((item, index) => ({ item, index, score: score(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

/**
 * The rep's showcase: a video, photos, a PDF, a link, and a customer quote. Every part
 * is optional. With nothing to show, it falls back to a short "About" block built only
 * from the business's public profile, or renders nothing at all. A server component:
 * no client JS. Videos open in a new tab; nothing is embedded.
 */
export function ProspectShowcase({
  showcase,
  business,
  relevance,
}: {
  showcase: Showcase;
  business?: ShowcaseBusiness | null;
  /** Orders items only; nothing from it is rendered. */
  relevance?: ShowcaseRelevance | null;
}) {
  const { quote } = showcase;
  const items = rankShowcaseItems(showcase.items, relevance);
  if (items.length === 0 && !quote) {
    const about = businessFallback(business);
    if (!about) return null;
    return (
      <section
        id="about"
        tabIndex={-1}
        className={styles.section}
        aria-label={`About ${about.name}`}
      >
        <h2 className={styles.caption}>About {about.name}</h2>
        {about.services.length > 0 ? (
          <ul className={styles.services}>
            {about.services.map((service) => (
              <li key={service}>{service}</li>
            ))}
          </ul>
        ) : null}
        {about.host ? <p className={styles.cardMeta}>{about.host}</p> : null}
      </section>
    );
  }
  const name = business?.companyName?.trim();
  // Give the visitor a choice only when separate published examples support it.
  const targets = new Set<string>();
  const choices = (business?.services ?? [])
    .flatMap((label) => {
      const words = wordsOf(label);
      const match = items.find(
        (item) =>
          !targets.has(item.id) &&
          Array.from(wordsOf([item.title, item.takeaway].join(' '))).some((word) =>
            words.has(word),
          ),
      );
      if (!match) return [];
      targets.add(match.id);
      return [{ label, id: match.id }];
    })
    .slice(0, 3);
  const count = items.length + (quote ? 1 : 0);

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
    <section id="portfolio" tabIndex={-1} className={styles.section} aria-label="Showcase">
      <h2 className={styles.caption}>
        {name ? `Work from ${name}` : 'Portfolio'}
        {count > 1 ? <span className={styles.count}> · {count}</span> : null}
      </h2>

      {choices.length > 1 && (
        <nav aria-label="Choose a work example" className="mb-3">
          <p className="mb-2 text-sm">What would you like to explore?</p>
          <div className="flex flex-wrap gap-2">
            {choices.map(({ id, label }) => (
              <a
                className="inline-flex min-h-11 items-center rounded-xl border px-3 text-sm wrap-anywhere"
                key={id}
                href={'#work-' + id}
              >
                {label}
              </a>
            ))}
          </div>
        </nav>
      )}
      {blocks.map((block) =>
        block.type === 'card' ? (
          <div
            key={block.item.id}
            id={'work-' + block.item.id}
            tabIndex={-1}
            className={styles.item}
          >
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
                <li key={photo.id} tabIndex={-1} id={'work-' + photo.id}>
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
