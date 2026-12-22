import { RepBack } from '../../rep-header-actions';
import { requireRep } from '@/lib/db/server';
import { EventForm } from './event-form';
import styles from '../../signal.module.css';

export const metadata = { title: 'New event' };

export default async function NewEventPage() {
  await requireRep();
  return (
    <div className={`${styles.eventsScreen} ${styles.signalForms}`}>
      <header className={styles.eventsHeading}>
        <RepBack href="/events" label="Events" />
        <h1 className={styles.screenTitle}>New event</h1>
      </header>
      <EventForm />
    </div>
  );
}
