'use client';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useLayoutEffect,
  useState,
  useCallback,
  Activity,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { startOfflineSync } from '@/lib/offline/browser';
import { offlineStore, type Draft } from '@/lib/offline/store';
import {
  OWNER,
  CLOSED,
  watchAccount,
  remembered,
  remember,
  cacheCaptureTopics,
  clearOtherCaptureTopics,
} from '@/lib/capture/phone-owner';
import { visibleDrafts, type startPerson } from '@/lib/capture/phone-save';
import { CaptureRun } from './sessions/[id]/edit/run';
import { PhonePerson } from './sessions/[id]/edit/phone-person';

type Person = ReturnType<typeof startPerson>;
const Phone = createContext<{
  owner: string;
  drafts: Draft[];
  signIn: boolean;
  open: (person: Person, draft?: Draft) => void;
  refresh: () => void;
} | null>(null);
export const usePhone = () => useContext(Phone);

export function PhoneShell({
  owner,
  topics,
  children,
}: {
  owner: string;
  topics: string[] | null;
  children: ReactNode;
}) {
  useEffect(() => {
    if (navigator.onLine && topics) cacheCaptureTopics(owner, topics);
  }, [owner, topics]);
  const router = useRouter();
  const [active, setActive] = useState(true);
  const [capture, display] = useState<{ person: Person; draft?: Draft } | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [signIn, request] = useState(false);
  const waiting = useRef(new Set<string>());
  const [tick, refresh] = useState(0);
  const close = useCallback(() => {
    display(null);
    if (navigator.onLine) router.refresh();
  }, [router]);
  useLayoutEffect(() => {
    if (!active) return;
    clearOtherCaptureTopics(owner);
    const old = remembered();
    if (old && old !== owner) {
      // Only the neutral assets are reusable. Revoke the previous offline identity.
      try {
        localStorage.removeItem(OWNER);
      } catch {}
    }
    const stop = () => {
      setActive(false);
      location.reload();
    };
    const unwatch = watchAccount(window, owner, stop);
    const update = () => refresh((i) => i + 1);
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(OWNER) : null;
    if (channel) {
      channel.onmessage = (event) => {
        if (event.data !== owner) stop();
        else update();
      };
      channel.postMessage(owner);
    }
    const runner = startOfflineSync({
      onAccount: (id) => {
        if (id !== owner) stop();
        else request(false);
      },
      onSignInRequired: () => request(true),
      onSettled: update,
      onError: update,
    });
    const closing = () => {
      runner.stop();
      unsubscribe();
      channel?.close();
      setDrafts([]);
    };
    window.addEventListener(CLOSED, closing);
    const unsubscribe = offlineStore.onDraftSaved(() => {
      update();
      channel?.postMessage(owner);
    });
    window.addEventListener('focus', update);
    return () => {
      runner.stop();
      channel?.close();
      unsubscribe();
      window.removeEventListener('focus', update);
      window.removeEventListener(CLOSED, closing);
      unwatch();
    };
  }, [owner, active]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const read = () =>
      void offlineStore
        .listMine(owner)
        .then((list) => {
          if (!alive) return;
          const mine = visibleDrafts(owner, list);
          const pending = new Set(
            mine.filter((d) => d.state !== 'needs_attention').map((d) => d.id),
          );
          if (
            !capture &&
            navigator.onLine &&
            location.pathname === '/dashboard' &&
            [...waiting.current].some(
              (id) =>
                !pending.has(id) && !mine.some((d) => d.id === id && d.lastError !== 'photos_kept'),
            )
          )
            router.refresh();
          waiting.current = pending;
          setDrafts(mine);
        })
        .catch(() => {});
    read();
    const timer = setInterval(() => {
      if (waiting.current.size && navigator.onLine && !document.hidden) read();
    }, 2500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [owner, tick, active, capture, router]);
  if (!active) return <a href="/dashboard">Reload Today</a>;
  return (
    <Phone.Provider
      value={{
        owner,
        drafts,
        signIn,
        open: (person, draft) => {
          if (person.owner === owner) {
            remember(owner);
            display({ person, draft });
          }
        },
        refresh: () => refresh((i) => i + 1),
      }}
    >
      <Activity mode={capture ? 'hidden' : 'visible'}>{children}</Activity>
      {capture && (
        <CaptureRun
          key={capture.person.id}
          owner={owner}
          initial={capture.person.id}
          eventId={capture.person.eventId}
          closePhone={close}
        >
          <PhonePerson person={capture.person} draft={capture.draft} />
        </CaptureRun>
      )}
    </Phone.Provider>
  );
}
