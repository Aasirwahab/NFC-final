'use client';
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
import { apiSend } from '@/lib/http/client';
import { CameraRun, type Picture } from './camera-run';

type Run = {
  picture: Picture;
  resume: () => void;
  restart: () => void;
  enable: (active: boolean) => void;
  next: (id: string, name: string) => void;
  undo: () => void;
  notice: { id: string; name: string } | null;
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
  loadAction: load,
  children,
}: {
  owner: string;
  initial: string;
  loadAction: (id: string) => Promise<ReactNode>;
  children: ReactNode;
}) {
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
  const [enabled, enable] = useState(false);
  const [person, setPerson] = useState<ReactNode>(null);
  const [notice, notify] = useState<Run['notice']>(null);
  const [previous, revisit] = useState<ReactNode>(null);
  const previousId = useRef('');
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
    try {
      sessionStorage.removeItem(key);
    } catch {}
  }, [key]);
  // Server refreshes can supply a new action identity. Only a new route may restore a run.
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  }, [load]);
  async function undo() {
    if (!notice || working.current) return;
    const token = ++version.current;
    working.current = true;
    setBusy(true);
    try {
      const form = await loader.current(notice.id);
      if (token !== version.current) return;
      previousId.current = notice.id;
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
  const refresh = useCallback(async () => {
    if (working.current) return;
    const token = ++version.current;
    try {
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
    async (idSaved?: string, name?: string) => {
      if (previousId.current) {
        if (previousId.current === idSaved) {
          version.current++;
          previousId.current = '';
          revisit(null);
          setError('');
        }
        return;
      }
      if (idSaved && idSaved !== current.current) return;
      if (working.current) return;
      working.current = true;
      setBusy(true);
      setError('');
      const token = ++version.current;
      try {
        notify(null);
        pending.current ||= crypto.randomUUID();
        sessionStorage.setItem(key, 'pending:' + pending.current);
        const { id } = await apiSend<{ id: string }>('/api/sessions', 'POST', {
          session_id: pending.current,
        });
        if (token !== version.current) return;
        sessionStorage.setItem(key, id);
        const content = await loader.current(id);
        if (token !== version.current) return;
        current.current = id;
        pending.current = '';
        if (idSaved && name) notify({ id: idSaved, name });
        setPerson(content);
      } catch {
        if (token === version.current) setError('Could not open the next person. Try again.');
      } finally {
        working.current = false;
        setBusy(false);
      }
    },
    [key],
  );
  const [restoring, setRestoring] = useState(true);
  const [recover, setRecover] = useState(false);
  useEffect(() => {
    let active = true;
    const invalidate = () => {
      version.current++;
    };
    const timer = setTimeout(async () => {
      try {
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
  }, [key, next, refresh]);
  useEffect(() => {
    if (!enabled) return;
    let idle = false;
    let timer: ReturnType<typeof setTimeout>;
    function reset() {
      idle = false;
      clearTimeout(timer);
      timer = setTimeout(() => {
        idle = true;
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
      if (!idle) {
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
  }, [camera, enabled]);
  return (
    <RunContext.Provider
      value={{
        enable,
        picture,
        resume: () => camera.resume(),
        restart: () => camera.restart(),
        next,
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
        <button onClick={() => (pending.current ? void next() : void refresh())}>{error}</button>
      ) : (
        <>
          {previous}
          {/* Suspend effects and retain every in-progress field while correcting the saved person. */}
          <Activity mode={previous ? 'hidden' : 'visible'}>{person ?? children}</Activity>
        </>
      )}
    </RunContext.Provider>
  );
}
