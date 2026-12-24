import type { Artefact } from '@/lib/landing/artefact';
import styles from './their-page.module.css';

/** The visual lib/landing/artefact.ts chose. A server component: no JavaScript is sent for it. */
export function ArtefactPanel({ artefact, first }: { artefact: Artefact; first: string }) {
  if (artefact.kind === 'steps')
    return (
      <section className={styles.artefact} aria-label={`Worth checking, from ${first}`}>
        <h2 className={styles.caption}>Worth checking</h2>
        <ol className={styles.lines}>
          {artefact.steps.map((step) => (
            <li key={step} dir="auto">
              {step}
            </li>
          ))}
        </ol>
      </section>
    );
  if (artefact.kind === 'before-after')
    return (
      <section className={styles.artefact} aria-label="Before and after">
        <dl className={styles.sides}>
          <div>
            <dt>Before</dt>
            <dd dir="auto">{artefact.before}</dd>
          </div>
          <div>
            <dt>After</dt>
            <dd dir="auto">{artefact.after}</dd>
          </div>
        </dl>
      </section>
    );
  return (
    <section className={styles.artefact} aria-label="In short">
      <dl className={styles.facts}>
        <div>
          <dt>We talked about</dt>
          <dd dir="auto">{artefact.topic}</dd>
        </div>
        <div>
          <dt>How {first} helps</dt>
          <dd dir="auto">{artefact.help}</dd>
        </div>
        <div>
          <dt>Proof</dt>
          <dd dir="auto">
            {artefact.proof}
            {artefact.proofBy ? <small>{artefact.proofBy}</small> : null}
          </dd>
        </div>
      </dl>
    </section>
  );
}
