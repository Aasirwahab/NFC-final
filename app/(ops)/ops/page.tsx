import { requireStaff } from '@/lib/auth/staff';
import Link from 'next/link';
import { listReps, type OpsRep } from '@/lib/ops/data';
import { env } from '@/lib/env';
import { listOpenAlerts } from '@/lib/ops/alerts';
import { CodeSearch } from './code-search';
import { AlertsCard } from './alerts-card';
import { EventControls } from './event-controls';
import { eventLiveUntil } from '@/lib/search/event';

export const metadata = { title: 'Operator console' };

function todo(rep: OpsRep): string[] {
  return [
    rep.stock.needsWriting > 0 ? `${rep.stock.needsWriting} to write` : '',
    rep.stock.needsVerifying > 0 ? `${rep.stock.needsVerifying} to check` : '',
    rep.openOrders > 0 ? `${rep.openOrders} open order${rep.openOrders > 1 ? 's' : ''}` : '',
  ].filter(Boolean);
}

export default async function OpsHome({ searchParams }: PageProps<'/ops'>) {
  await requireStaff();
  const { error } = await searchParams;
  const [reps, alerts, eventEnd] = await Promise.all([
    listReps(),
    listOpenAlerts(),
    eventLiveUntil(),
  ]);
  const systemChecks: [string, boolean][] = [
    ['Pitch model', Boolean(env.MODEL_API_KEY && env.MODEL_PITCH !== 'mock')],
    ['Chat model', Boolean(env.MODEL_API_KEY && env.MODEL_CHAT !== 'mock')],
    ['Vision model', Boolean(env.MODEL_API_KEY && env.MODEL_VISION && env.MODEL_VISION !== 'mock')],
    ['Search key', Boolean(env.SEARCH_API_KEY)],
    ['LinkedIn profile switch', env.PERSON_ENRICH_ENABLED],
    ['Profile provider key', Boolean(env.APIFY_TOKEN)],
    ['Cron secret', Boolean(env.CRON_SECRET)],
    ['Worker secret', Boolean(env.WORKER_SECRET)],
    ['Chat enabled', env.CHAT_ENABLED],
  ];

  return (
    <div>
      <AlertsCard alerts={alerts} />

      <h1 className="font-display text-ink text-2xl font-bold tracking-tight">Reps and stock</h1>
      <p className="text-ink-3 mt-1 text-[13px]">
        <Link href="/ops/scorecard" className="underline underline-offset-2">
          Pilot scorecard
        </Link>
      </p>

      <EventControls
        liveUntil={
          eventEnd ? new Date(eventEnd).toISOString().slice(0, 16).replace('T', ' ') : null
        }
      />

      {error ? (
        <p className="text-crit mt-3 text-[13px]" role="alert">
          {error === 'user_not_found'
            ? 'That user does not exist.'
            : error === 'alert_resolve_failed'
              ? 'Could not resolve that alert. Try again.'
              : 'Check the batch details.'}
        </p>
      ) : null}

      <div className="mt-4">
        <CodeSearch />
      </div>

      <section className="border-line bg-surface shadow-card mt-5 rounded-xl border px-4 py-3.5">
        <h2 className="text-ink text-[15px] font-semibold">System checks</h2>
        <p className="text-ink-3 mt-1 text-[12px]">
          Configuration only. Profile lookup needs both the LinkedIn switch and provider key. These
          checks do not contact the provider.
        </p>
        <dl className="mt-3 grid gap-2 text-[13px] sm:grid-cols-2">
          {systemChecks.map(([label, ready]) => (
            <div key={label} className="flex items-center justify-between gap-3">
              <dt className="text-ink-2">{label}</dt>
              <dd className={ready ? 'text-ok font-medium' : 'text-crit font-medium'}>
                {ready ? 'Ready' : label === 'LinkedIn profile switch' ? 'Off' : 'Missing'}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <ul className="mt-5 flex flex-col gap-2.5">
        {reps.map((rep) => (
          <li key={rep.id}>
            <Link
              href={`/ops/users/${rep.id}`}
              className="border-line bg-surface shadow-card block rounded-xl border px-4 py-3.5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-ink truncate text-[15px] font-semibold">
                    {rep.name ?? 'No name yet'}
                  </p>
                  <p className="text-ink-3 truncate text-[12px]">{rep.email}</p>
                </div>
                {!rep.name ? (
                  <span className="bg-accent/10 text-accent shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium">
                    No profile
                  </span>
                ) : rep.lowStock ? (
                  <span className="bg-crit/10 text-crit shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium">
                    Low stock
                  </span>
                ) : null}
              </div>
              <p className="text-ink-2 mt-2 font-mono text-[12px]">
                {rep.stock.ready} ready · {rep.stock.inStock - rep.stock.ready} not programmed ·{' '}
                {rep.stock.handedOut} out · {rep.stock.lost} lost
              </p>
              {todo(rep).length > 0 ? (
                <p className="text-ink-3 mt-1 text-[12px]">{todo(rep).join(' · ')}</p>
              ) : null}
              <div className="border-line mt-3 border-t pt-2">
                <p
                  className={
                    rep.readiness.ready
                      ? 'text-ok text-[13px] font-semibold'
                      : 'text-crit text-[13px] font-semibold'
                  }
                >
                  {rep.readiness.ready ? 'Ready' : 'Needs attention'}
                </p>
                <p className="text-ink-2 mt-1 text-[12px]">
                  In-stock cards:{' '}
                  {rep.stock.inStock - rep.stock.needsWriting - rep.stock.needsVerifying} verified ·{' '}
                  {rep.stock.inStock - rep.stock.needsWriting} written · {rep.stock.inStock} issued
                </p>
                {!rep.readiness.ready ? (
                  <p className="text-ink-3 mt-1 text-[12px]">
                    Missing: {rep.readiness.missing.join(' · ')}
                  </p>
                ) : null}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
