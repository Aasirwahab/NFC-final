import { Download } from 'lucide-react';
import { z } from 'zod';
import { getProfile, listEvents, listSessions } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { boardDateContext } from '@/lib/rep/board';
import { parseFollowupPrefs } from '@/lib/domain/followup-prefs';
import { DockActions } from '../dock-actions';
import styles from '../signal.module.css';
import { People } from './people-board';

export const metadata = { title: 'People' };
export const dynamic = 'force-dynamic';

export default async function PeoplePage({ searchParams }: PageProps<'/people'>) {
  const rep = await requireRep();
  const { event, filter } = await searchParams;
  const eventId = z.uuid().safeParse(event).data;
  const [events, profile, sessions] = await Promise.all([
    listEvents(rep.userId),
    getProfile(rep.userId),
    listSessions(rep.userId, { board: true }),
  ]);
  const now = new Date();

  return (
    <People
      sessions={sessions}
      events={events}
      eventId={eventId}
      filter={filter === 'needs-you' ? 'needs-you' : undefined}
      action={
        <div className={styles.exportRow}>
          <a href="/api/leads/export" className={styles.textAction}>
            <Download size={18} aria-hidden="true" /> Export all (CSV)
          </a>
          <DockActions mode="header" />
        </div>
      }
      timezone={boardDateContext(now, profile?.timezone ?? 'UTC').timezone}
      now={now}
      reviewBeforeLive={profile?.review_before_live ?? false}
      phoneOff={parseFollowupPrefs(profile?.followup_prefs).phone_off}
    />
  );
}
