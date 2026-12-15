import Link from 'next/link';
import { Check } from 'lucide-react';
import type { firstLeadSteps } from '@/lib/rep/onboarding';
import styles from '@/app/(app)/signal.module.css';

export function FirstRunChecklist({ steps }: { steps: ReturnType<typeof firstLeadSteps> }) {
  return (
    <section className={`${styles.tile} mt-3 grid gap-2`} aria-labelledby="first-lead-title">
      <h2 id="first-lead-title" className="text-xl font-semibold">
        Three steps to your first lead
      </h2>
      <ol className="grid gap-2">
        {steps.map((step, index) => (
          <li key={step.href}>
            <Link className={styles.onboardingStep} href={step.href}>
              <span className={styles.onboardingNumber} aria-hidden="true">
                {step.done ? <Check size={20} /> : index + 1}
              </span>
              <span>
                <span className="block font-semibold">{step.label}</span>
                <span className="text-ink-2 block">{step.hint}</span>
              </span>
              <span className={styles.label}>{step.done ? 'Done' : 'To do'}</span>
            </Link>
          </li>
        ))}
      </ol>
      <Link href="/cards#tap-guide" className="underline underline-offset-4">
        Read the tap guide
      </Link>
    </section>
  );
}
