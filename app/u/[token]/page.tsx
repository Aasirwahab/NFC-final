import { notFound, redirect } from 'next/navigation';
import styles from '@/app/ui-slice.module.css';
import { optOut } from '@/lib/autopilot/service';
import { getProfile } from '@/lib/db/rep';
import { readOne } from '@/lib/db/read';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { readOptOutToken } from '@/lib/mailbox/crypto';

/**
 * The way out of Autopilot's emails: one button, no sign-in, no reason asked. Opening the page
 * changes nothing, because mail scanners open every link. It stays up while AUTOPILOT_ENABLED is
 * off, so an email already sent always has a working way out; without a valid token it is a 404.
 */
export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Emails',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

const read = (token: string) =>
  env.AUTOPILOT_SECRET_KEY ? readOptOutToken(env.AUTOPILOT_SECRET_KEY, token) : null;

export default async function OptOutPage({ params }: PageProps<'/u/[token]'>) {
  const { token } = await params;
  const who = read(token);
  if (!who) notFound();
  const [profile, listed] = await Promise.all([
    getProfile(who.userId),
    serviceClient()
      .from('do_not_contact')
      .select('reason')
      .eq('user_id', who.userId)
      .eq('address_hash', who.addressHash)
      .maybeSingle(),
  ]);
  const out = readOne('opt-out read', listed)?.reason === 'opted_out';
  const name = profile?.full_name?.trim().split(/\s+/)[0];

  async function stop() {
    'use server';
    // Read again here: the button's data comes from the browser.
    const person = read(token);
    if (!person) notFound();
    await optOut(person.userId, person.addressHash);
    redirect(`/u/${token}`);
  }

  return (
    <div className={`${styles.surface} ${styles.publicPage} ${styles.prospectPage}`}>
      <main className="flex-1 pt-16">
        <h1 className={`${styles.headline} ${styles.still}`}>
          {out ? 'Done' : name ? `Stop emails from ${name}?` : 'Stop these emails?'}
        </h1>
        {out ? (
          <p className={styles.companyLine} role="status">
            {name ? `${name}'s follow-ups` : 'Follow-ups'} won&rsquo;t reach you any more.
          </p>
        ) : (
          <form action={stop} className="mt-6">
            <button type="submit" className={styles.primaryAction}>
              Stop emails
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
