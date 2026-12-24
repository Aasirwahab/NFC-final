'use client';
import { DockActions } from '../../dock-actions';
import { practiceStep } from '../actions';
import styles from '../welcome.module.css';
export function Meet() {
  return (
    <div className={styles.grow} onClickCapture={() => void practiceStep('done')}>
      <DockActions label="Meet someone" />
    </div>
  );
}
