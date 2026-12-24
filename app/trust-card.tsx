import type { ReactNode } from 'react';
import styles from './trust.module.css';

export function TrustCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <article className={styles.card}>
      <h1>{title}</h1>
      {description ? <p className={styles.description}>{description}</p> : null}
      {children}
    </article>
  );
}
