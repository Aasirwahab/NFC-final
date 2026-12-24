import { loadBatchReview } from '@/lib/autopilot/batch-view';
import { notFound } from 'next/navigation';
import { BOUNCE_PAUSE_LINE } from '@/lib/autopilot/copy';
import { listSent, loadAutopilot } from '@/lib/autopilot/view';
import { getProfile } from '@/lib/db/rep';
import { requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { boardDateContext } from '@/lib/rep/board';
import { PageSlide } from '../page-slide';
import { ScreenHeader } from '../screen-header';
import signal from '../signal.module.css';
import { ResumeButton } from './send-actions';
import { AutopilotLists, resultLine } from './lists';

export const metadata = { title: 'Autopilot' };
export const dynamic = 'force-dynamic';

export default async function AutopilotPage() {
  if (!env.AUTOPILOT_ENABLED) notFound();
  const { userId } = await requireRep();
  const now = new Date();
  const [view, profile, sent] = await Promise.all([
    loadAutopilot(userId, now.getTime()),
    getProfile(userId),
    listSent(userId),
  ]);
  if (!view) notFound();
  const batch = await loadBatchReview(userId, view);
  const { timezone } = boardDateContext(now, profile?.timezone ?? 'UTC');

  return (
    <PageSlide>
      <div className={signal.signalScreen}>
        <ScreenHeader
          back={{ href: '/dashboard', label: 'Today' }}
          title="Autopilot"
          meta={
            view.settings.bouncePaused
              ? undefined
              : !view.settings.enabled || view.settings.paused
                ? 'Off. Nothing goes out.'
                : view.results
                  ? resultLine(view.results)
                  : undefined
          }
        />
        {view.settings.bouncePaused && (
          <div className={signal.workRow}>
            <span>{BOUNCE_PAUSE_LINE}</span>
            <ResumeButton />
          </div>
        )}
        <AutopilotLists
          sent={sent}
          batch={batch}
          view={view}
          now={now.getTime()}
          timeZone={timezone}
        />
      </div>
    </PageSlide>
  );
}
