'use client';
import { Sheet } from '../elements';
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

export function Practice({ open, children }: { open: boolean; children: React.ReactNode }) {
  const close = () => void practiceStep('practice');
  return (
    <>
      <button className={styles.quiet} onClick={() => void practiceStep('follow-up')}>
        Practise on Sam
      </button>
      {open && (
        <Sheet title="Sam’s follow-up" close={close}>
          {children}
          <button className={styles.main} onClick={close}>
            Done
          </button>
        </Sheet>
      )}
    </>
  );
}
