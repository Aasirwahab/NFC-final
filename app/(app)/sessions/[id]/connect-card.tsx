'use client';

import { Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import {
  clearCardConnection,
  connectLeadCard,
  startCardConnection,
} from '@/lib/capture/connect-card';
import { useRun } from './edit/run';
import signal from '../../signal.module.css';

export function ConnectCard({
  id,
  title,
  label = 'Connect a card',
  plus,
}: {
  plus?: boolean;
  id: string;
  title: string;
  label?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const intentStarted = useRef(false);
  const heading = useId();
  const field = useId();
  const run = useRun();
  const router = useRouter();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (intentStarted.current) clearCardConnection(id);
    };
  }, [id]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await connectLeadCard(id, code);
      dialog.current?.close();
      if (run) run.refresh();
      else router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not connect the card. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        variant="secondary"
        className="shrink-0 whitespace-nowrap"
        onClick={() => {
          startCardConnection(id, title);
          intentStarted.current = true;
          dialog.current?.showModal();
        }}
      >
        {plus ? (
          <>
            <Plus size={16} aria-hidden="true" />
            {label}
          </>
        ) : (
          label
        )}
      </Button>
      <dialog
        ref={dialog}
        className={signal.dialog}
        aria-labelledby={heading}
        onClose={() => {
          clearCardConnection(id);
          intentStarted.current = false;
        }}
      >
        <h2 id={heading} className="text-xl font-semibold">
          Connect a card
        </h2>
        <p className="my-3">Tap a physical card with this phone, or enter its printed number.</p>
        <form onSubmit={submit}>
          <label htmlFor={field}>Card number</label>
          <div className="mt-2 flex gap-2">
            <Input
              id={field}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              className="min-w-0 font-mono uppercase"
              placeholder="K7M3-PQ2X"
              maxLength={40}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
            />
            <Button type="submit" disabled={busy || !code.trim()}>
              {busy ? 'Connecting…' : 'Connect'}
            </Button>
          </div>
          {error ? (
            <p className="text-crit mt-2 text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </form>
        <Button variant="secondary" className="mt-3" onClick={() => dialog.current?.close()}>
          Close
        </Button>
      </dialog>
    </>
  );
}
