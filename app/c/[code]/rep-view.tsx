'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Wordmark } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { COLOUR_HEX, type ColourTag } from '@/lib/domain/colours';
import { apiSend } from '@/lib/http/client';
import {
  clearCardConnection,
  connectLeadCard,
  pendingCardConnection,
  type CardConnectionIntent,
} from '@/lib/capture/connect-card';
import type { Resolved } from '@/lib/db/landing';

/**
 * The rep view of `/c/[code]` (spec §8).
 *
 * The rep taps the card on their OWN phone. iOS opens the URL; this is what they
 * see. Tapping an unused card registers it on the spot (operating model v2), so
 * there is nothing to fill in while facing a prospect. Tapping is optional: a card
 * handed over untapped is added later by its code.
 *
 * This render explicitly DOES NOT count as a tap (§10.4). The server never calls
 * record_prospect_view on this branch.
 */

type RepResolved = Extract<Resolved, { audience: 'rep' }>;

export function RepView({
  resolved,
  registeredBy,
}: {
  resolved: RepResolved;
  registeredBy: string;
}) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-[34rem] flex-col px-5 pb-10">
      <header className="flex items-center justify-between pt-6">
        <Link href="/dashboard">
          <Wordmark />
        </Link>
        <span className="text-ink-3 font-mono text-[11px] tracking-[0.08em] uppercase">
          Your card
        </span>
      </header>

      <main className="flex flex-1 flex-col justify-center py-8">
        {resolved.session ? (
          <AlreadyRegistered session={resolved.session} />
        ) : resolved.cardStatus === 'voided' ? (
          <VoidedCard code={resolved.code} />
        ) : (
          <RegisterCard code={resolved.code} registeredBy={registeredBy} />
        )}
      </main>
    </div>
  );
}

function CardBadge({ sequence, colour }: { sequence: number; colour: string }) {
  const hex = COLOUR_HEX[colour as ColourTag] ?? '#6F685F';

  return (
    <div className="flex items-center gap-2.5">
      <span
        aria-hidden="true"
        className="h-3.5 w-3.5 rounded-full ring-2 ring-white"
        style={{ backgroundColor: hex }}
      />
      <span className="text-ink-3 text-sm font-medium">
        Card {sequence} — {colour}
      </span>
    </div>
  );
}

/**
 * Tapping a card that is already registered is nearly always a rep checking which
 * card this is. So this is a UI state, not an error page (§12.1).
 */
function AlreadyRegistered({ session }: { session: NonNullable<RepResolved['session']> }) {
  // The server already resolved the name (withLeadIdentity in lib/db/landing.ts); keep the
  // contact-form parser out of the prospect bundle.
  const who = session.prospect_name?.trim() || session.prospect_company?.trim() || 'New lead';

  return (
    <div>
      <h1 className="font-display text-ink text-3xl font-bold tracking-tight" dir="auto">
        {who}
      </h1>
      <div className="mt-3">
        <CardBadge sequence={session.event_sequence_number} colour={session.colour_tag} />
      </div>

      <p className="text-ink-2 mt-3 text-[15px]">
        Registered {relativeTime(session.registered_at)}
      </p>

      <div className="mt-7 flex flex-col gap-2.5">
        <Link href={`/sessions/${session.id}/edit`} className="contents">
          <Button size="block">
            {session.details_completed_at ? 'Open session' : 'Add details'}
          </Button>
        </Link>
        <Link href="/dashboard" className="contents">
          <Button variant="secondary" size="block">
            Back to today
          </Button>
        </Link>
      </div>

      {session.first_viewed_at ? (
        <p className="bg-ok-bg text-ok mt-5 rounded-lg px-3 py-2.5 text-sm font-medium">
          They have tapped it — {relativeTime(session.first_viewed_at)}.
        </p>
      ) : null}

      {!session.details_completed_at && !session.first_viewed_at ? (
        <ReleaseCard sessionId={session.id} />
      ) : null}
    </div>
  );
}

/**
 * A card activated before the event but never handed out goes back into the pile
 * for the next one. Offered only while there is no sign it left the rep's hand;
 * the server re-checks (release_card).
 */
function ReleaseCard({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function release() {
    setBusy(true);
    setError(null);
    try {
      await apiSend(`/api/sessions/${sessionId}/release`, 'POST', {});
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not release. Try again.');
      setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="text-ink-3 hover:text-ink-2 mt-6 text-[13px] underline underline-offset-2"
      >
        Didn&rsquo;t hand this one out? Release it for another event
      </button>
    );
  }

  return (
    <div className="border-line mt-6 rounded-2xl border p-4">
      <p className="text-ink text-[15px] font-semibold">Is this card still in your hand?</p>
      <p className="text-ink-2 mt-1 text-[13px] leading-snug">
        Only release a card you&rsquo;re holding. If someone already has it, they would later see
        the next person&rsquo;s page.
      </p>
      <div className="mt-3 flex gap-2">
        <Button type="button" onClick={release} disabled={busy}>
          {busy ? 'Releasing…' : 'Yes, release it'}
        </Button>
        <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>
          Cancel
        </Button>
      </div>
      {error ? <p className="text-warn mt-2 text-[13px]">{error}</p> : null}
    </div>
  );
}

function VoidedCard({ code }: { code: string }) {
  return (
    <div>
      <h1 className="font-display text-ink text-2xl font-bold tracking-tight">
        This card was voided
      </h1>
      <p className="text-ink-2 mt-2 text-[15px]">
        Card <span className="font-mono">{code}</span> was marked as damaged, lost or
        mis-registered. Use a fresh card — this one cannot be reused.
      </p>
      <Link href="/dashboard" className="contents">
        <Button variant="secondary" size="block" className="mt-6">
          Back to today
        </Button>
      </Link>
    </div>
  );
}

function RegisterCard({ code, registeredBy }: { code: string; registeredBy: string }) {
  const router = useRouter();
  const started = useRef(false);
  // One id per visit: a retry after a timeout must land on the same session, not
  // ask the server to claim the card a second time.
  const sessionId = useRef(crypto.randomUUID());
  const [connection, setConnection] = useState<CardConnectionIntent | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const register = useCallback(async () => {
    setError(null);
    try {
      // The session id is generated on the device, so a double tap or a retry lands
      // once (§15.4). The event is chosen server-side: the one that is on.
      const { session } = await apiSend<{ session: { id: string } }>(
        '/api/sessions/tap-register',
        'POST',
        { session_id: sessionId.current, code, registered_by: registeredBy },
      );
      router.replace(`/sessions/${session.id}/edit?registered=1`);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Could not register. Try again in a moment.',
      );
    }
  }, [code, registeredBy, router]);

  // Tapping an unused card IS registering it: no form between the tap and the
  // handover. The ref stops React's dev double-mount from registering twice.
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active || started.current) return;
      started.current = true;
      const intent = pendingCardConnection();
      if (intent) setConnection(intent);
      else void register();
    });
    return () => {
      active = false;
    };
  }, [register]);

  if (connection) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold wrap-anywhere">
          Connect card {code} to <bdi>{connection.title}</bdi>?
        </h1>
        <Button
          disabled={connecting}
          onClick={async () => {
            setConnecting(true);
            setError(null);
            try {
              await connectLeadCard(connection.id, code);
              router.replace(`/sessions/${connection.id}/edit`);
            } catch (caught) {
              setError(caught instanceof Error ? caught.message : 'Could not connect the card.');
            } finally {
              setConnecting(false);
            }
          }}
        >
          {connecting ? 'Connecting…' : 'Connect to lead'}
        </Button>
        <Button
          variant="secondary"
          disabled={connecting}
          onClick={() => {
            clearCardConnection(connection.id);
            setConnection(null);
            void register();
          }}
        >
          Register as a new lead
        </Button>
        {error ? (
          <p className="text-crit" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      <p className="text-ink-3 font-mono text-[11px] tracking-[0.08em] uppercase">Card {code}</p>
      <h1 className="font-display text-ink mt-1 text-3xl font-bold tracking-tight">
        {error ? 'Could not register this card' : 'Registering this card…'}
      </h1>
      <p className="text-ink-2 mt-2 text-[15px]">
        {error
          ? 'Hand it over anyway. You can add them later with the card code.'
          : 'Hand it over. Add their details once you have stepped away.'}
      </p>
      {error ? (
        <div className="mt-6 flex flex-col gap-4">
          <p
            className="bg-crit-bg text-crit rounded-lg px-3 py-2.5 text-sm font-medium"
            role="alert"
          >
            {error}
          </p>
          <Button size="block" onClick={() => void register()}>
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** "4 minutes ago" — the only time format this app needs. */
function relativeTime(iso: string): string {
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);

  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}
