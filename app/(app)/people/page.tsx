import { boardPhotos } from '@/lib/enrich/person/board-photos';
import { Download } from 'lucide-react';
import { z } from 'zod';
import { getProfile, listEvents, listSessions } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { boardDateContext } from '@/lib/rep/board';
import { parseFollowupPrefs } from '@/lib/domain/followup-prefs';
import { DockActions } from '../dock-actions';
import styles from '../signal.module.css';
import { parsePeopleFilter } from './next-contact';
import { People } from './people-board';

export const metadata = { title: 'People' };
export const dynamic = 'force-dynamic';

export default async function PeoplePage({ searchParams }: PageProps<'/people'>) {
  const rep = await requireRep();
  const { event, filter, noContact } = await searchParams;
  const eventId = z.uuid().safeParse(event).data;
  const [events, profile, sessions] = await Promise.all([
    listEvents(rep.userId),
    getProfile(rep.userId),
    listSessions(rep.userId, { board: true }),
  ]);
  const issues = new Map<string, string>();
  const photos = await boardPhotos(rep.userId, sessions, issues);
  const now = new Date();

  return (
    <People
      owner={rep.userId}
      sessions={sessions.map((s) => ({
        ...s,
        photoUrl: photos.get(s.id),
        profileIssue: issues.get(s.id),
      }))}
      events={events}
      eventId={eventId}
      filter={parsePeopleFilter(filter)}
      noContact={filter === 'no-contact' || noContact === '1'}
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
