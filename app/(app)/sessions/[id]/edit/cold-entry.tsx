import { useState, useEffect, useCallback } from 'react';
import { ColdDrafts } from './cold-drafts';
import { offlineStore, type Draft } from '@/lib/offline/store';
import { accountDenied } from '@/lib/capture/phone-owner';
import s from './session.module.css';
import { createRoot } from 'react-dom/client';
import { apiGet } from '@/lib/http/client';
import { startOfflineSync } from '@/lib/offline/browser';
import { OWNER, remembered, clearPhone } from '@/lib/capture/phone-owner';
import { startPerson } from '@/lib/capture/phone-save';
import { CaptureRun } from './run';
import { PhonePerson } from './phone-person';
import './cold.css';

const owner = remembered();
const root = createRoot(document.getElementById('capture')!);
function ColdCapture({ owner }: { owner: string }) {
  const [person, setPerson] = useState<ReturnType<typeof startPerson> | Draft | null>(() =>
    startPerson(owner),
  );
  const [drafts, list] = useState<Draft[]>([]);
  const today = useCallback(() => setPerson(null), []);
  useEffect(() => {
    if (person) return;
    let live = true;
    const read = () =>
      void offlineStore
        .listMine(owner)
        .then((rows) => {
          if (live) list(rows);
        })
        .catch(() => {});
    read();
    const timer = setInterval(read, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [owner, person]);
  if (!person)
    return (
      <div className={s.root}>
        <div className={s.lead}>
          <a href="/dashboard" className={s.pill}>
            Today
          </a>
          <ColdDrafts owner={owner} drafts={drafts} open={setPerson} />
          <button className={s.primary} onClick={() => setPerson(startPerson(owner))}>
            New lead
          </button>
        </div>
      </div>
    );
  return (
    <CaptureRun
      key={person.id}
      owner={owner}
      initial={person.id}
      eventId={person.eventId}
      closePhone={today}
      offerBooking={false}
    >
      <PhonePerson person={person} draft={'revision' in person ? person : undefined} />
    </CaptureRun>
  );
}
function locked() {
  root.render(<a href="/sign-in">Sign in to sync</a>);
}
// The static URL itself is never a second, online entrance to the app.
if (!owner || location.pathname !== '/dashboard') locked();
else {
  const runner = startOfflineSync({
    onSignInRequired: stop,
    onApprovalRequired: (required) => {
      if (required) stop();
    },
    onAccount: (id) => {
      if (id !== owner) stop();
    },
  });
  function stop() {
    runner.stop();
    locked();
    if (remembered() === owner) void clearPhone();
  }
  function check() {
    if (remembered() !== owner) return stop();
    if (!navigator.onLine) return;
    void apiGet<{ owner: string }>('/api/sessions/offline-account')
      .then((data) => {
        if (data.owner !== owner) {
          stop();
        }
      })
      .catch((error) => {
        if (accountDenied(error)) stop();
      });
  }
  window.addEventListener('storage', (e) => {
    if (e.key === OWNER || !e.key) check();
  });
  window.addEventListener('online', check);
  window.addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', check);
  root.render(<ColdCapture owner={owner} />);
  check();
}
