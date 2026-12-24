import styles from './their-page.module.css';

/** The lower half of the page: one card of short closed rows. */
export function Rows({ children }: { children: React.ReactNode }) {
  return <div className={styles.rows}>{children}</div>;
}

/** Plain <details>: it opens without JavaScript. Links into a closed row are opened by reveal(). */
export function Row({
  title,
  sub,
  open = false,
  children,
}: {
  title: string;
  sub?: string | null;
  open?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details className={styles.row} open={open}>
      <summary>
        <span>
          <b dir="auto">{title}</b>
          {sub ? <small dir="auto">{sub}</small> : null}
        </span>
      </summary>
      <div className={styles.rowBody}>{children}</div>
    </details>
  );
}
