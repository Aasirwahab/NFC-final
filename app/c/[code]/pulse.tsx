'use client';

import { useId, useState } from 'react';
import { Compass, FlaskConical, MessagesSquare } from 'lucide-react';
import styles from './pulse.module.css';

export function pulseBriefs(topic: string, first: string) {
  return [
    {
      label: 'Compare options',
      Icon: Compass,
      title: 'A quick comparison',
      steps: [
        'Write down how you handle “' + topic + '” today.',
        'Ask ' + first + ' for one alternative and what it would cost to try.',
        'Compare the time, cost and effort for one real example.',
      ],
    },
    {
      label: 'Try a test',
      Icon: FlaskConical,
      title: 'A small experiment',
      steps: [
        'Pick one recent example of “' + topic + '”.',
        'Choose one measure, such as minutes spent or repeat requests. Record today’s number.',
        'Change one step for a week. Compare the same measure before deciding whether to continue.',
      ],
    },
    {
      label: 'Call agenda',
      Icon: MessagesSquare,
      title: 'A suggested 15-minute agenda',
      steps: [
        '5 min · Walk ' + first + ' through one example of “' + topic + '”.',
        '5 min · Discuss what you’ve tried and what would count as progress.',
        '5 min · Agree on one next step, who owns it and when to check in.',
      ],
    },
  ];
}

export function Pulse({ topic, first }: { topic: string; first: string }) {
  const [index, setIndex] = useState<number | null>(null);
  const id = useId();
  if (!topic.trim()) return null;
  const options = pulseBriefs(topic.trim(), first);
  const picked = index === null ? null : options[index];
  return (
    <section className={styles.pulse} aria-labelledby={id}>
      <p className={styles.label}>Insignar Pulse</p>
      <h2 id={id}>What would help you most?</h2>
      <div className={styles.choices}>
        {options.map(({ label, Icon }, i) => (
          <button
            key={label}
            type="button"
            aria-pressed={index === i}
            aria-controls={id + '-brief'}
            onClick={() => setIndex(index === i ? null : i)}
          >
            <span>
              <Icon size={21} aria-hidden="true" />
            </span>
            {label}
          </button>
        ))}
      </div>
      <div id={id + '-brief'} aria-live="polite" aria-atomic="true">
        {picked && (
          <div className={styles.brief} key={picked.label}>
            <h3>{picked.title}</h3>
            <ol>
              {picked.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}
