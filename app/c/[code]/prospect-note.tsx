import styles from '@/app/ui-slice.module.css';
import type { BusinessProfile, RepProfile } from '@/lib/db/landing';
import { midSentence, pitchParagraphs, sentenceEnds } from '@/lib/domain/pitch';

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
  return (
    <>
      {/* Context first (where we met), then the greeting, then what it is about. */}
      <p className={styles.metaLine}>
        <span className={styles.signalDot} aria-hidden="true" />
        {context}
      </p>
      <h1
        className={prospectFirst ? `${styles.headline} ${styles.greeting}` : styles.headline}
        data-size={prospectFirst ? greetingSize(prospectFirst, greeting) : undefined}
      >
        {prospectFirst
          ? hello(prospectFirst, greeting)
          : lead
            ? `About ${midSentence(lead)}`
            : `Nice to meet you`}
      </h1>
      {prospectFirst && lead ? (
        <h2 className={styles.topicLine}>About {midSentence(lead)}</h2>
      ) : null}
      <div className={styles.arrive}>
        {/* The rep's own one-line promise, from their business profile. Nothing is made up. */}
        {tagline ? <p className={styles.outcomeLine}>{tagline}</p> : null}
        {companyLine ? <p className={styles.companyLine}>{companyLine}</p> : null}
      </div>

      <div className={styles.rule} aria-hidden="true" />
    </>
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

function hello(name: string, greeting: string | null): string {
  return greeting ? `${greeting}, ${name}` : `Hi ${name}`;
}

/** The big greeting shrinks for long names so it never runs off a phone. */
function greetingSize(name: string, greeting: string | null): 'l' | 'm' | 's' {
  const length = hello(name, greeting).length;
  return length <= 7 ? 'l' : length <= 10 ? 'm' : 's';
}

function initials(fullName: string): string {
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
        <div
          aria-hidden="true"
          className="bg-accent-soft text-accent font-display flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-lg font-semibold"
        >
          {initials(rep.fullName)}
        </div>
      )}

      <div className="min-w-0">
        <p className="font-display text-ink truncate text-[17px] font-semibold tracking-tight">
          {rep.fullName}
        </p>
        <p className="text-ink-2 truncate text-sm">
          {titleLine(rep.title, business?.companyName ?? null)}
        </p>
      </div>
      {children}
    </header>
  );
}

// Aim for one short thought. Keep a brief greeting with the next sentence and
// never truncate a long sentence just to meet the display budget.
function splitNote(body: string[]) {
  const budget = 150;
  const shown: string[] = [];
  let length = 0;
  for (const [index, paragraph] of body.entries()) {
    if (length + paragraph.length > budget) {
      if (length >= 36) return { shown, rest: body.slice(index) };
      const cut = sentenceEnds(paragraph).find((end) => length + end >= 36);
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
        <p key={index}>{paragraph}</p>
      ))}
      {rest.length > 0 ? (
        <details className={`${styles.more} group/note`}>
          <summary>
            <span className="group-open/note:hidden">Read the rest</span>
            <span className="hidden group-open/note:inline">Show less</span>
          </summary>
          {rest.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </details>
      ) : null}
      {signOff ? (
        // The rep's first name as a handwritten signature; the text stays real text.
        <p className={styles.signOff}>
          <span className={styles.signature}>{firstName(signer)}</span>
        </p>
      ) : null}
    </div>
  );
}
