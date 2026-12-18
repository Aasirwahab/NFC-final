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
        {options.map((option) => (
          <div className={styles.brief} hidden={option.label !== picked?.label} key={option.label}>
            <Takeaway brief={option} active={option.label === picked?.label} />
          </div>
        ))}
      </div>
    </section>
  );
}

type Brief = ReturnType<typeof pulseBriefs>[number];
export function briefText(brief: Brief, completed: number[], note: string) {
  return [
    brief.title,
    '',
    ...brief.steps.map((s, i) => (completed.includes(i) ? '[x] ' : '[ ] ') + s),
    '',
    note.trim() ? 'My next step: ' + note.trim() : 'My next step: __________________',
  ].join('\n');
}

function Takeaway({ brief, active }: { brief: Brief; active: boolean }) {
  const [done, setDone] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [status, setStatus] = useState('');
  const text = briefText(brief, done, note);
  if (!active) return null;
  return (
    <div className={styles.takeaway}>
      <h3>{brief.title}</h3>
      {brief.steps.map((step, i) => (
        <label key={step}>
          <input
            type="checkbox"
            checked={done.includes(i)}
            onChange={() => {
              setStatus('');
              setDone(done.includes(i) ? done.filter((x) => x !== i) : [...done, i]);
            }}
          />
          <span>{step}</span>
        </label>
      ))}
      <label>
        My next step
        <input
          type="text"
          maxLength={180}
          autoComplete="off"
          placeholder="One thing to try"
          value={note}
          onChange={(e) => {
            setStatus('');
            setNote(e.target.value);
          }}
        />
      </label>
      <p>Private to this tab. Save a copy before leaving.</p>
      <div>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setStatus('Copied');
            } catch {
              setStatus('Copy unavailable. Download your plan instead.');
            }
          }}
        >
          Copy plan
        </button>
        <button
          type="button"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = 'my-next-step.txt';
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
          }}
        >
          Download plan
        </button>
      </div>
      <p role="status">{status}</p>
    </div>
  );
}
