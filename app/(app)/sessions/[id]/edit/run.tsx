'use client';
import { ChevronLeft } from 'lucide-react';
import {
  Activity,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { captureOptions, createPerson, draftSynced, startPerson } from '@/lib/capture/phone-save';
import { hasContact } from '@/lib/capture/lead-validation';
import { offlineStore, type Draft } from '@/lib/offline/store';
import { apiGet, apiSend, NetworkError } from '@/lib/http/client';
import { BookNow, type BookingPerson, type BookingUpdate } from './book-now';
import { PhonePerson } from './phone-person';
import { CameraRun, type Picture } from './camera-run';
import { RunSummary, type RunLead } from './run-summary';

type RecordSave = (
  id: string,
  name: string,
  draft?: Draft | null,
  reachable?: boolean,
  joinedId?: string,
) => void;

type Run = {
  owner: string;
  closePhone?: () => void;
  picture: Picture;
  resume: () => void;
  restart: () => void;
  enable: (active: boolean) => void;
  next: RecordSave;
  complete: RecordSave;
  record: RecordSave;
  count: number;
  showSummary: () => void;
  undo: () => void;
  notice: {
    id: string;
    name: string;
    phone?: boolean;
    photosKept?: boolean;
    booked?: boolean;
  } | null;
  revisiting: boolean;
  refresh: () => void;
  busy: boolean;
  error: string;
  finish: () => void;
  automatic: (id: string) => boolean;
};
export const RunContext = createContext<Run | null>(null);
export function useRun() {
  return useContext(RunContext);
}
export function CaptureRun({
  owner,
  initial,
  eventId,
  closePhone,
  offerBooking = true,
  resumeCapture = true,
  loadAction: load,
  children,
}: {
  owner: string;
  initial: string;
  eventId?: string;
  closePhone?: () => void;
  offerBooking?: boolean;
  resumeCapture?: boolean;
  loadAction?: (id: string) => Promise<ReactNode>;
  children: ReactNode;
}) {
  const [booking, setBooking] = useState<{
    id: string;
    person: BookingPerson;
    advance: () => Promise<void>;
  } | null>(null);
  const [picture, display] = useState<Picture>('starting');
  const [camera] = useState(
    () =>
      new CameraRun(
        () =>
          navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } },
            audio: false,
          }),
        display,
      ),
  );
  const paused = useRef(false);
  const resumeTimer = useRef<() => void>(() => {});
  const [enabled, enable] = useState(false);
  const [person, setPerson] = useState<ReactNode>(null);
  const [notice, notify] = useState<Run['notice']>(null);
  const [previous, revisit] = useState<ReactNode>(null);
  const lastDraft = useRef<Draft | null>(null);
  const previousId = useRef('');
  const people = useRef<RunLead[]>([]);
  const [savedPeople, setSavedPeople] = useState<RunLead[]>([]);
  const count = savedPeople.length;
  const [summary, setSummary] = useState(false);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => notify(null), 6000);
    return () => clearTimeout(timeout);
  }, [notice]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const current = useRef(initial),
    version = useRef(0),
    pending = useRef(''),
    working = useRef(false);
  const automaticIds = useRef(new Set<string>());
  const key = 'insignar:run:' + owner + ':' + initial;
  const finish = useCallback(() => {
    version.current++;
    people.current = [];
    try {
      sessionStorage.removeItem(key);
      sessionStorage.removeItem(key + ':people');
    } catch {}
  }, [key]);
  const record = useCallback<RecordSave>(
    (id, name, draft, reachable, joinedId) => {
      const target = joinedId ?? id;
      const existing = people.current.find((person) => person.id === target);
      const saved: RunLead = {
        id: target,
        name,
        reachable:
          reachable ??
          hasContact({
            phone: draft?.fields.prospect_phone ?? '',
            email: draft?.fields.prospect_email ?? '',
            linkedin: draft?.fields.linkedin_url ?? '',
          }),
        ...(draft ? { phone: true, revision: draft.revision } : {}),
        ...(existing?.booked ? { booked: true } : {}),
      };
      people.current = existing
        ? people.current
            .filter((person) => person.id !== id || id === target)
            .map((person) => (person.id === target ? saved : person))
        : [...people.current.filter((person) => person.id !== id), saved];
      setSavedPeople(people.current);
      try {
        sessionStorage.setItem(key + ':people', JSON.stringify(people.current));
      } catch {}
      lastDraft.current = draft ?? null;
      notify(
        draft
          ? {
              id: target,
              name,
              phone: true,
              ...(draft.lastError === 'photos_kept' ? { photosKept: true } : {}),
            }
          : { id: target, name, booked: saved.booked },
      );
    },
    [key],
  );
  function updateBooking(id: string, update: BookingUpdate) {
    if (!people.current.some((person) => person.id === id)) return;
    people.current = people.current.map((person) =>
      person.id === id ? { ...person, ...update } : person,
    );
    setSavedPeople(people.current);
    try {
      sessionStorage.setItem(key + ':people', JSON.stringify(people.current));
    } catch {}
    if (update.booked)
      notify((notice) => (notice?.id === id ? { ...notice, booked: true } : notice));
  }
  useEffect(() => {
    if (!notice?.phone || !lastDraft.current) return;
    const { id, name, photosKept } = notice;
    const draft = lastDraft.current;
    let active = true;
    async function update() {
      try {
        const [ack, local] = await Promise.all([
          offlineStore.acknowledged(owner, draft.id),
          offlineStore.get(owner, draft.id),
        ]);
        if (!active || lastDraft.current !== draft) return;
        const reachable = people.current.find((person) => person.id === id)?.reachable;
        if (
          local &&
          (local.revision > draft.revision ||
            (local.revision === draft.revision && local.lastError === 'photos_kept'))
        ) {
          if (!photosKept || local.revision !== draft.revision)
            record(
              draft.id,
              local.fields.prospect_name || local.fields.prospect_company || name,
              local,
              reachable || !!local.joinedTo,
              local.joinedTo,
            );
          return;
        }
        if (
          local?.photos.length ||
          ((ack?.revision ?? 0) < draft.revision && !(photosKept && !local))
        )
          return;
        const joinedId = ack?.joinedTo ?? draft.joinedTo;
        record(draft.id, name, null, reachable || !!joinedId, joinedId);
        // Without a server form loader, Undo can still edit the acknowledged phone draft.
        if (!load && !joinedId && ack?.revision === draft.revision) lastDraft.current = draft;
      } catch {}
    }
    void update();
    const timer = setInterval(update, 1500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [notice, owner, record, load]);
  // Server refreshes can supply a new action identity. Only a new route may restore a run.
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  }, [load]);
  async function openSaved(person: { id: string; phone?: boolean }, fromSummary = false) {
    if (working.current) return;
    const token = ++version.current;
    working.current = true;
    setBusy(true);
    try {
      const last = lastDraft.current;
      const saved = !fromSummary && last?.id === person.id && !last.joinedTo ? last : null;
      const draft = person.phone ? await offlineStore.get(owner, person.id) : undefined;
      if (!draft && !saved && !loader.current) {
        // The standalone offline shell has no Next router.
        window.location.assign(new URL('/sessions/' + person.id + '/edit', window.location.origin));
        return;
      }
      const form = draft ? (
        <PhonePerson key={draft.id} person={draft} draft={draft} />
      ) : saved ? (
        <PhonePerson key={saved.id} person={saved} synced={saved} />
      ) : (
        await loader.current?.(person.id)
      );
      if (token !== version.current) return;
      if (!form) throw new Error('Unavailable');
      previousId.current = person.id;
      setSummary(false);
      revisit(form);
      notify(null);
      setError('');
    } catch {
      if (token === version.current) setError('Could not reopen the saved contact.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  function undo() {
    if (notice) return openSaved(notice);
  }
  const refresh = useCallback(async () => {
    if (working.current) return;
    const token = ++version.current;
    try {
      if (!loader.current) return;
      const content = await loader.current(previousId.current || current.current);
      if (token === version.current) {
        if (previousId.current) revisit(content);
        else setPerson(content);
        setError('');
      }
    } catch {
      if (token === version.current) setError('Could not reload this person. Try again.');
    }
  }, []);
  const next = useCallback(
    async (
      idSaved?: string,
      name?: string,
      draft?: Draft | null,
      reachable?: boolean,
      joinedId?: string,
    ) => {
      if (previousId.current) {
        if (previousId.current === idSaved) {
          if (idSaved && name) record(idSaved, name, draft, reachable, joinedId);
          version.current++;
          previousId.current = '';
          revisit(null);
          notify(null);
          setError('');
        }
        return;
      }
      if (idSaved && idSaved !== current.current) return;
      if (working.current) return;
      if (idSaved && name) record(idSaved, name, draft, reachable, joinedId);
      working.current = true;
      setBusy(true);
      setError('');
      const token = ++version.current;
      try {
        const person = startPerson(owner, eventId);
        if (pending.current) person.id = pending.current;
        pending.current = person.id;
        const remember = (value: string) => {
          try {
            sessionStorage.setItem(key, value);
          } catch {}
        };
        if (!closePhone) remember('pending:' + person.id);
        let created = closePhone || draft ? null : await createPerson(person);
        if (token !== version.current) return;
        const id = created?.id ?? person.id;
        if (created && eventId) {
          // The server assigns a default event on create. Repeating this move is idempotent.
          try {
            await apiSend(
              '/api/sessions/' + id + '/event',
              'POST',
              { event_id: eventId },
              captureOptions(owner),
            );
          } catch (error) {
            if (!(error instanceof NetworkError)) throw error;
            // Keep the same id and event on the phone so sync can retry a lost acknowledgement.
            created = null;
          }
          if (token !== version.current) return;
        }
        let content: ReactNode;
        if (created && loader.current) {
          remember(id);
          try {
            content = await loader.current(id);
          } catch (error) {
            if (!(error instanceof TypeError) && navigator.onLine !== false) throw error;
            content = <PhonePerson key={id} person={{ ...person, id }} />;
          }
        } else {
          try {
            sessionStorage.removeItem(key);
          } catch {}
          content = <PhonePerson key={id} person={{ ...person, id }} />;
        }
        if (token !== version.current) return;
        current.current = id;
        pending.current = '';
        setPerson(content);
      } catch {
        if (token === version.current) setError('Could not open the next person. Try again.');
      } finally {
        working.current = false;
        setBusy(false);
      }
    },
    [key, owner, closePhone, eventId, record],
  );
  async function complete(
    id: string,
    name: string,
    draft?: Draft | null,
    reachable?: boolean,
    joinedId?: string,
  ) {
    if (working.current || booking || (previousId.current || current.current) !== id) return;
    // Someone captured from an event's own page is stored on the phone first, then sent at once.
    const sending = draft?.eventId && !draft.photos.length ? draft : null;
    if (!offerBooking || (draft && !sending) || !navigator.onLine) {
      return next(id, name, draft, reachable, joinedId);
    }
    record(id, name, draft, reachable, joinedId);
    const token = version.current;
    const finalId = joinedId ?? id;
    working.current = true;
    setBusy(true);
    const deadline = Date.now() + 2500;
    const saved = !sending || (await draftSynced(sending, 2000));
    const result = saved
      ? await apiGet<{ booking: BookingPerson | null }>('/api/sessions/' + finalId + '/booked', {
          ...captureOptions(owner),
          timeoutMs: Math.max(deadline - Date.now(), 1),
        }).catch(() => null)
      : null;
    working.current = false;
    setBusy(false);
    if (token !== version.current) return;
    if (!result?.booking || !navigator.onLine) return next(id, name, draft, reachable, joinedId);
    if (result.booking.email) updateBooking(finalId, { reachable: true });
    setBooking({
      id: finalId,
      person: result.booking,
      advance: async () => {
        if (token === version.current) {
          const saved = people.current.find((person) => person.id === finalId);
          await next(id, name, draft, saved?.reachable ?? reachable, joinedId);
          paused.current = false;
        }
        setBooking(null);
      },
    });
  }
  const [restoring, setRestoring] = useState(true);
  const [recover, setRecover] = useState(false);
  useEffect(() => {
    let active = true;
    const invalidate = () => {
      version.current++;
    };
    const timer = setTimeout(async () => {
      try {
        const history = sessionStorage.getItem(key + ':people');
        if (history) {
          people.current = JSON.parse(history) as RunLead[];
          setSavedPeople(people.current);
        }
        if (closePhone || !resumeCapture) return;
        const saved = sessionStorage.getItem(key);
        if (!saved) return;
        setRestoring(true);
        setRecover(true);
        if (saved.startsWith('pending:')) {
          pending.current = saved.slice(8);
          await next();
        } else {
          current.current = saved;
          await refresh();
        }
      } catch {
        /* Storage unavailable. The original session still works. */
      } finally {
        if (active) setRestoring(false);
      }
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      invalidate();
    };
  }, [key, next, refresh, closePhone, resumeCapture]);
  useEffect(() => {
    if (!enabled || summary || booking) return;
    resumeTimer.current = reset;
    let timer: ReturnType<typeof setTimeout>;
    function reset() {
      if (paused.current) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        paused.current = true;
        camera.stop();
        display('paused');
      }, 120000);
    }
    function hide() {
      clearTimeout(timer);
      camera.stop();
    }
    function show() {
      if (document.hidden) {
        hide();
        return;
      }
      if (!paused.current) {
        void camera.start();
        reset();
      }
    }
    const start = setTimeout(show, 0);
    document.addEventListener('visibilitychange', show);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', show);
    document.addEventListener('pointerdown', reset);
    document.addEventListener('keydown', reset);
    return () => {
      clearTimeout(start);
      hide();
      document.removeEventListener('visibilitychange', show);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', show);
      document.removeEventListener('pointerdown', reset);
      document.removeEventListener('keydown', reset);
    };
  }, [camera, enabled, summary, booking]);
  return (
    <RunContext.Provider
      value={{
        owner,
        closePhone,
        enable,
        picture,
        resume: () => {
          paused.current = false;
          resumeTimer.current();
          camera.resume();
        },
        restart: () => camera.restart(),
        next,
        complete,
        record,
        count,
        showSummary: () => setSummary(true),
        notice,
        undo,
        revisiting: !!previous,
        refresh,
        busy,
        error,
        finish,
        automatic: (id) => {
          if (automaticIds.current.has(id)) return false;
          try {
            if (sessionStorage.getItem('insignar:auto:' + id)) return false;
            sessionStorage.setItem('insignar:auto:' + id, '1');
          } catch {
            return false;
          }
          automaticIds.current.add(id);
          return true;
        },
      }}
    >
      {restoring ? (
        'Opening capture…'
      ) : error && !person && recover ? (
        <>
          <button onClick={() => (pending.current ? void next() : void refresh())}>{error}</button>
          <a href="/dashboard" onClick={finish}>
            <ChevronLeft size={20} aria-hidden="true" /> Today
          </a>
        </>
      ) : (
        <>
          {summary ? (
            <RunSummary
              people={savedPeople}
              onEdit={(lead) => void openSaved(lead, true)}
              onEnd={() => {
                finish();
                closePhone?.();
              }}
              endHref={closePhone ? undefined : '/dashboard'}
              onBack={() => setSummary(false)}
              error={error}
            />
          ) : (
            previous
          )}
          {/* Suspend effects and retain every in-progress field while correcting the saved person. */}
          <Activity mode={previous || summary || booking ? 'hidden' : 'visible'}>
            {person ?? children}
          </Activity>
          {booking && (
            <BookNow
              key={booking.id}
              owner={owner}
              id={booking.id}
              person={booking.person}
              onNext={booking.advance}
              onSaved={(update) => updateBooking(booking.id, update)}
            />
          )}
        </>
      )}
    </RunContext.Provider>
  );
}
