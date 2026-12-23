import { ScreenHeader } from '../../screen-header';
import { PageSlide } from '../../page-slide';
import { requireRep } from '@/lib/db/server';
import { EventForm } from './event-form';
import styles from '../../signal.module.css';

export const metadata = { title: 'New event' };

export default async function NewEventPage() {
  await requireRep();
  return (
    <PageSlide>
      <div className={`${styles.eventsScreen} ${styles.signalForms}`}>
        <ScreenHeader back={{ href: '/events', label: 'Events' }} title="New event" />
        <EventForm />
      </div>
    </PageSlide>
  );
}
