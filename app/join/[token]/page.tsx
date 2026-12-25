import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { signOutAction } from '@/app/(auth)/actions';
import { TrustCard } from '@/app/trust-card';
import { SignOutButton } from '@/components/sign-out-button';
import { getRep } from '@/lib/db/server';
import { getTeam, isToken, previewInvite } from '@/lib/db/team';
import { env } from '@/lib/env';
import { JoinForm } from './join-form';

export const dynamic = 'force-dynamic';

const SEES = [
  'How many people you met, can reach, followed up and booked',
  'The topics they asked about',
  'Drafts waiting for your OK, missing contacts, and a disconnected mailbox',
];
const NEVER = [
  'Who you met or their details',
  'Your notes, voice text, messages, inbox or calendar',
  'People you met before joining, unless you share them',
];

/** What the manager will and will not see comes before the button, never after it. */
export default async function JoinPage({ params }: PageProps<'/join/[token]'>) {
  if (!env.TEAMS_ENABLED) notFound();
  const { token } = await params;
  if (!isToken(token)) notFound();
  const rep = await getRep();
  if (!rep) redirect(`/sign-in?next=/join/${token}`);

  const invite = await previewInvite(token, rep.confirmedEmail ?? '');
  if (invite.status !== 'ok') {
    // Back here after joining: the link is spent, the team is in Settings.
    if (invite.status === 'invalid' && (await getTeam(rep.userId))) redirect('/settings/team');
    if (invite.status === 'wrong_email')
      return (
        <TrustCard
          title="Different email"
          description={
            <>
              You are signed in as <bdi className="text-ink font-medium">{rep.email}</bdi>. Sign in
              with the address that was invited.
            </>
          }
        >
          <SignOutButton action={signOutAction} />
        </TrustCard>
      );
    return (
      <TrustCard
        title={invite.status === 'expired' ? 'Invite expired' : 'Invite not found'}
        description="Ask your manager for a new one."
      >
        <Link href="/dashboard" className="inline-flex min-h-11 items-center underline">
          Open INSIGNAR
        </Link>
      </TrustCard>
    );
  }

  return (
    <TrustCard
      title={`Join ${invite.team}`}
      description={
        <>
          {invite.inviter?.trim() ? <bdi>{invite.inviter.trim()}</bdi> : 'A manager'} invited you as
          a {invite.role}.
        </>
      }
    >
      <Facts title="Managers will see" items={SEES} />
      <Facts title="Managers will not see" items={NEVER} />
      <p className="text-ink-2 text-sm">
        Team events are added to your Events. People you save there count for the team, and still
        count if you leave.
      </p>
      <JoinForm token={token} />
    </TrustCard>
  );
}

function Facts({ title, items }: { title: string; items: string[] }) {
  return (
    <section>
      <h2 className="text-sm font-bold">{title}</h2>
      <ul className="text-ink-2 mt-1 grid list-disc gap-1 ps-5 text-[15px]">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
