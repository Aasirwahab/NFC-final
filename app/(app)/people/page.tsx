import { loadAutopilot } from '@/lib/autopilot/view';
import { env } from '@/lib/env';
import { repSetupWarnings } from '../setup-warnings';
import { boardPhotos } from '@/lib/enrich/person/board-photos';
import { Download } from 'lucide-react';
import { z } from 'zod';
import { getProfile, listEvents, listSessions } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { boardDateContext } from '@/lib/rep/board';
import { parseFollowupPrefs } from '@/lib/domain/followup-prefs';
import { SetupButton } from '../rep-header-actions';
import { ShowQr } from '@/components/show-qr';
import styles from '../signal.module.css';
import { parsePeopleFilter, parsePeopleSort } from './next-contact';
import { People } from './people-board';

export const metadata = { title: 'People' };
export const dynamic = 'force-dynamic';

export default async function PeoplePage({ searchParams }: PageProps<'/people'>) {
  const rep = await requireRep();
  const { event, filter, noContact, sort } = await searchParams;
  const eventId = z.uuid().safeParse(event).data;
  const now = new Date();
  const [events, profile, sessions, autopilot] = await Promise.all([
    listEvents(rep.userId),
    getProfile(rep.userId),
    listSessions(rep.userId, { board: true }),
    env.AUTOPILOT_ENABLED ? loadAutopilot(rep.userId, now.getTime()).catch(() => null) : null,
  ]);
  const issues = new Map<string, string>();
  const photos = await boardPhotos(rep.userId, sessions, issues);

  return (
    <People
      owner={rep.userId}
      planned={autopilot?.upcoming}
      needs={
        autopilot?.settings.enabled && !autopilot.settings.paused ? autopilot.needs : undefined
      }
      sessions={sessions.map((s) => ({
        ...s,
        photoUrl: photos.get(s.id),
        profileIssue: issues.get(s.id),
      }))}
      events={events}
      eventId={eventId}
      filter={parsePeopleFilter(filter)}
      sort={parsePeopleSort(sort)}
      noContact={filter === 'no-contact' || noContact === '1'}
      action={
        <div className={styles.todayTools}>
          <SetupButton warnings={repSetupWarnings(profile?.booking_url)} />
          <ShowQr label="My QR" iconClassName={styles.roundControl} />
        </div>
      }
      footer={
        <a href="/api/leads/export" className={styles.peopleExport}>
          <Download size={20} aria-hidden="true" /> Export all (CSV)
        </a>
      }
      timezone={boardDateContext(now, profile?.timezone ?? 'UTC').timezone}
      now={now}
      reviewBeforeLive={profile?.review_before_live ?? false}
      phoneOff={parseFollowupPrefs(profile?.followup_prefs).phone_off}
    />
  );
}
