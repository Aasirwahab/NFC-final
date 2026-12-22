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
const today = () => location.reload();
function locked() {
  root.render(<a href="/dashboard">Open Today online to start Capture.</a>);
}
// The static URL itself is never a second, online entrance to the app.
if (!owner || location.pathname !== '/dashboard') locked();
else {
  const person = startPerson(owner);
  const runner = startOfflineSync();
  function stop() {
    runner.stop();
    locked();
  }
  function check() {
    if (remembered() !== owner) return stop();
    if (!navigator.onLine) return;
    void apiGet<{ owner: string }>('/api/sessions/offline-account')
      .then((data) => {
        if (data.owner !== owner) {
          stop();
          if (remembered() === owner) void clearPhone();
        }
      })
      .catch(() => {});
  }
  window.addEventListener('storage', (e) => {
    if (e.key === OWNER || !e.key) check();
  });
  window.addEventListener('online', check);
  window.addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', check);
  root.render(
    <CaptureRun owner={owner} initial={person.id} closePhone={today} loadAction={async () => null}>
      <PhonePerson person={person} />
    </CaptureRun>,
  );
  check();
}
