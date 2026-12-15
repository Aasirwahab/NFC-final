import { describeAlert, type StaffAlert } from '@/lib/ops/alerts';
import { resolveAlertAction } from './actions';

/** Unresolved system alerts for the developer. Renders nothing when there are none. */
export function AlertsCard({ alerts }: { alerts: StaffAlert[] }) {
  if (alerts.length === 0) return null;
  return (
    <section
      aria-label="System alerts"
      className="border-crit/30 bg-surface shadow-card mb-5 rounded-xl border px-4 py-3.5"
    >
      <h2 className="text-ink text-[15px] font-semibold">System alerts</h2>
      <ul className="divide-line-soft mt-2 divide-y">
        {alerts.map((a) => (
          <li key={a.id} className="flex items-start justify-between gap-3 py-2.5">
            <div className="min-w-0">
              <p className="text-ink font-mono text-[13px] font-semibold break-words">{a.event}</p>
              <p className="text-ink-2 mt-0.5 text-[12px]">{describeAlert(a.event)}</p>
              <p className="text-ink-3 mt-0.5 text-[12px]">
                {a.count}× · last seen{' '}
                <time dateTime={a.last_seen}>{a.last_seen.slice(0, 16).replace('T', ' ')} UTC</time>
              </p>
            </div>
            <form action={resolveAlertAction} className="shrink-0">
              <input type="hidden" name="id" value={a.id} />
              <button
                type="submit"
                className="border-line text-ink min-h-9 rounded-lg border px-3 text-[12px] font-medium"
              >
                Resolve
              </button>
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}
