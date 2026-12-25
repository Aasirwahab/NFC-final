'use client';

import { useState } from 'react';
import s from './session.module.css';

export type RunLead = {
  id: string;
  name: string;
  reachable: boolean;
  booked?: boolean;
  phone?: boolean;
  revision?: number;
};

export function RunSummary({
  people,
  onEdit,
  onEnd,
  endHref,
  onBack,
  error,
}: {
  people: RunLead[];
  onEdit: (person: RunLead) => void;
  onEnd: () => void;
  endHref?: string;
  onBack: () => void;
  error: string;
}) {
  const [show, setShow] = useState(false);
  const missing = people.filter((person) => !person.reachable);
  const booked = people.filter((person) => person.booked).length;
  return (
    <div className={s.root}>
      <section className={s.lead} aria-labelledby="run-summary">
        <button className={s.back} onClick={onBack}>
          Back to camera
        </button>
        <h1 id="run-summary" className={s.runCount}>
          {people.length} met, {people.length - missing.length} you can reach
        </h1>
        {booked > 0 && <p>{booked} booked</p>}
        {missing.length > 0 && (
          <button className={s.pill} aria-expanded={show} onClick={() => setShow(!show)}>
            Needs contact · {missing.length}
          </button>
        )}
        {show && (
          <ul className="grid gap-2">
            {missing.map((person) => (
              <li key={person.id}>
                <button className={s.pill} onClick={() => onEdit(person)}>
                  <bdi>{person.name}</bdi>
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && <p role="alert">{error}</p>}
        {endHref ? (
          <a href={endHref} className={s.primary} onClick={onEnd}>
            Done
          </a>
        ) : (
          <button className={s.primary} onClick={onEnd}>
            Done
          </button>
        )}
      </section>
    </div>
  );
}
