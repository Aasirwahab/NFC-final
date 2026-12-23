import { PageSlide } from './page-slide';
import styles from './signal.module.css';

/**
 * Shown while the next screen's data loads. Without it a tap looks like nothing
 * happened for a second or more.
 */
export default function AppLoading() {
  return (
    <PageSlide>
      <div role="status" aria-label="Loading" className={styles.skeleton}>
        <i />
        <div>
          {[0, 1, 2, 3].map((row) => (
            <span key={row}>
              <i />
              <i />
              <i />
            </span>
          ))}
        </div>
      </div>
    </PageSlide>
  );
}
