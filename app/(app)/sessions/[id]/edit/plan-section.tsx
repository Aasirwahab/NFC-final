import type { Plan } from '@/lib/enrich/plan';

/**
 * What the pitch was built on, for the rep only: the problem as the plan read it, the angle and
 * the next step. Private details are counted, never listed. The prospect's page never shows this.
 */
export function PlanSection({ plan }: { plan: Plan }) {
  const rows = [
    { label: 'Their problem', value: plan.their_real_problem },
    { label: 'Angle', value: plan.angle },
    { label: 'Next step', value: plan.next_step },
  ];
  const kept = plan.never_mention.length;
  return (
    <section className="border-line bg-surface my-4 rounded-xl border p-4">
      <h2 className="text-ink font-semibold">Plan</h2>
      <dl className="mt-2 space-y-2 text-sm wrap-anywhere">
        {rows.map(({ label, value }) => (
          <div key={label}>
            <dt className="text-ink-2 font-medium">{label}</dt>
            <dd className="text-ink">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-ink-2 mt-3 text-sm">
        Kept private: {kept} {kept === 1 ? 'detail' : 'details'}
      </p>
    </section>
  );
}
