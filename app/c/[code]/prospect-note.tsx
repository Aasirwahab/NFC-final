import styles from '@/app/ui-slice.module.css';
import page from './their-page.module.css';
import type { BusinessProfile, RepProfile } from '@/lib/db/landing';
import { midSentence, pitchParagraphs, sentenceEnds } from '@/lib/domain/pitch';

/**
 * The three-second top: where they met, who this is for, their words. "Their words" is the topic
 * the rep chose; without one it stays general, because nothing typed privately may show here.
 */
export function ProspectIntro({
  context,
  greeting = null,
  prospectFirst,
  lead,
  tagline,
  companyLine,
}: {
  context: string;
  /** By the visitor's clock; without one it is a plain "Hi". */
  greeting?: string | null;
  prospectFirst: string | null;
  lead: string | null;
  tagline: string | null;
  companyLine: string;
}) {
  const topic = lead ? midSentence(lead) : null;
  return (
    <>
      <p className={styles.metaLine}>
        <span className={styles.signalDot} aria-hidden="true" />
        <span>{context}</span>
      </p>
      <h1 className={page.hook} data-size={topic && topic.length > 60 ? 's' : undefined}>
        {prospectFirst ? (
          <span className={page.hello}>
            {greeting ?? 'Hi'}
            {greeting ? ', ' : ' '}
            <bdi>{prospectFirst}</bdi>
          </span>
        ) : null}{' '}
        {topic ? (
          <>
            About <mark dir="auto">{topic}</mark>
          </>
        ) : (
          'About our conversation'
        )}
      </h1>
      {/* The rep's own one-line promise, from their business profile. Nothing is made up. */}
      {tagline ? (
        <p className={page.answer}>
          <bdi>{tagline}</bdi>
        </p>
      ) : null}
      {companyLine ? (
        <p className={styles.companyLine}>
          <bdi>{companyLine}</bdi>
        </p>
      ) : null}
    </>
  );
}

/** The note, on the one dark card. The caption says where it came from, never what was typed. */
export function NotePanel({
  first,
  caption,
  children,
}: {
  first: string;
  caption: string | null;
  children: React.ReactNode;
}) {
  return (
    <section className={`${styles.pitchSection} ${page.note}`} aria-label={`A note from ${first}`}>
      {caption ? <p className={styles.sourceCaption}>{caption}</p> : null}
      {children}
    </section>
  );
}

/** "Director · Acme", but not "Director, Acme · Acme" when the title already names it. */
function titleLine(title: string | null, company: string | null): string {
  const t = title?.trim() || null;
  const c = company?.trim() || null;
  if (t && c && t.toLowerCase().includes(c.toLowerCase())) return t;
  return [t, c].filter(Boolean).join(' · ');
}

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName;
}

export function initials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '?';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase();
}

export function Header({
  rep,
  business,
  children,
}: {
  children?: React.ReactNode;
  rep: Pick<RepProfile, 'fullName' | 'title' | 'photoUrl'>;
  business: Pick<BusinessProfile, 'companyName'> | null;
}) {
  return (
    <header className="flex items-center gap-3.5">
      {rep.photoUrl ? (
        /*
         * A plain <img> on purpose. photo_url is an arbitrary URL the rep typed,
         * so next/image would reject any host not in remotePatterns and the rep
         * would silently lose their face on the one page that must not look
         * broken. Revisit when photos move to Supabase Storage on a known host.
         */
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={rep.photoUrl}
          alt=""
          width={56}
          height={56}
          className="border-line h-14 w-14 shrink-0 rounded-full border object-cover"
        />
      ) : (
        <div aria-hidden="true" className="flex shrink-0 items-center justify-center rounded-full">
          {initials(rep.fullName)}
        </div>
      )}

      <div className="min-w-0">
        <p className="text-ink truncate">
          <bdi>{rep.fullName}</bdi>
        </p>
        <p className="truncate">
          <bdi>{titleLine(rep.title, business?.companyName ?? null)}</bdi>
        </p>
      </div>
      {children}
    </header>
  );
}

// Aim for one short thought. Keep a brief greeting with the next sentence and
// never truncate a long sentence just to meet the display budget.
// A bare "good to meet you at X" is not one: it takes about a line and a half to say something.
const MIN_SHOWN = 60;
function splitNote(body: string[]) {
  const budget = 150;
  const shown: string[] = [];
  let length = 0;
  for (const [index, paragraph] of body.entries()) {
    if (length + paragraph.length > budget) {
      if (length >= MIN_SHOWN) return { shown, rest: body.slice(index) };
      const cut = sentenceEnds(paragraph).find((end) => length + end >= MIN_SHOWN);
      if (cut) {
        shown.push(paragraph.slice(0, cut));
        return { shown, rest: [paragraph.slice(cut).trim(), ...body.slice(index + 1)] };
      }
    }
    shown.push(paragraph);
    length += paragraph.length;
    if (shown.length === 2) break;
  }
  return { shown, rest: body.slice(shown.length) };
}

export function Pitch({ text, signer }: { text: string; signer: string }) {
  const { body, signOff } = pitchParagraphs(text, signer);
  const { shown, rest } = splitNote(body);
  return (
    <div className={`${styles.pitch} ${styles.arrive}`}>
      {shown.map((paragraph, index) => (
        <p key={index} dir="auto">
          {paragraph}
        </p>
      ))}
      {rest.length > 0 ? (
        <details className={`${styles.more} group/note`}>
          <summary>
            <span className="group-open/note:hidden">Read the rest</span>
            <span className="hidden group-open/note:inline">Show less</span>
          </summary>
          {rest.map((paragraph, index) => (
            <p key={index} dir="auto">
              {paragraph}
            </p>
          ))}
        </details>
      ) : null}
      {signOff ? (
        // The rep's first name as a handwritten signature; the text stays real text.
        <p className={styles.signOff}>
          <span className={styles.signature} dir="auto">
            {firstName(signer)}
          </span>
        </p>
      ) : null}
    </div>
  );
}

export function askLabel(first: string) {
  return Array.from(first).length > 12 ? 'Ask' : `Ask ${first}`;
}
