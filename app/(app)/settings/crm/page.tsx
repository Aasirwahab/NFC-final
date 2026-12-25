import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Button, buttonStyles } from '@/components/ui/button';
import { crmReady } from '@/lib/crm/runtime';
import { crmSummary } from '@/lib/crm/store';
import { leadCopy } from '@/lib/crm/types';
import { requireRep } from '@/lib/db/server';
import { env } from '@/lib/env';
import { PageSlide } from '../../page-slide';
import { ScreenHeader } from '../../screen-header';
import styles from '../../signal.module.css';
import { SettingsRow } from '../settings-row';
import { disconnect, sendEarlier } from './actions';

export const metadata = { title: 'CRM' };

const messages: Record<string, string> = {
  failed: 'HubSpot could not complete that. Try again.',
  cancelled: 'HubSpot sign-in was cancelled.',
  queued: 'Earlier people are queued.',
  disconnected: 'Disconnected. Existing HubSpot records stay there.',
  revoke_failed: 'Disconnected. Remove INSIGNAR in HubSpot to finish revoking access.',
};

export default async function CrmPage({
  searchParams,
}: {
  searchParams: Promise<{ hubspot?: string }>;
}) {
  if (!env.CRM_ENABLED) notFound();
  const rep = await requireRep();
  const { hubspot } = await searchParams;
  const summary = await crmSummary(rep.userId);
  const connection = summary?.connection;
  const ready = crmReady();
  const reconnect = connection?.status === 'reconnect';
  const message = hubspot && Object.hasOwn(messages, hubspot) ? messages[hubspot] : null;

  return (
    <PageSlide>
      <div className={styles.settingsScreen}>
        <ScreenHeader back={{ href: '/settings', label: 'Settings' }} title="CRM" />
        <div className="flex flex-col items-start gap-4">
          {ready && (!connection || reconnect) ? (
            <a className={buttonStyles({ className: 'w-full' })} href="/api/crm/hubspot/connect">
              {reconnect ? 'Reconnect HubSpot' : 'Connect HubSpot'}
            </a>
          ) : (
            <p className={`${styles.tile} w-full`}>
              {reconnect ? 'Reconnect HubSpot' : connection ? 'HubSpot connected' : 'Not connected'}
            </p>
          )}
          {message ? (
            <p role="status" className="text-ink-2 text-sm">
              {message}
            </p>
          ) : null}
          {summary && connection ? (
            <>
              <p className="text-ink-2 text-sm">
                {summary.sent} sent
                {summary.needsEmail
                  ? ` · ${summary.needsEmail} ${summary.needsEmail === 1 ? 'needs' : 'need'} an email`
                  : ''}
              </p>
              {summary.leads.length ? (
                <div className={`${styles.settingsCard} w-full`}>
                  {summary.leads.map(
                    ({ id, name, state }) =>
                      state && (
                        <SettingsRow
                          key={id}
                          href={'/sessions/' + id + '/edit'}
                          title={name}
                          subtitle={leadCopy[state]}
                          warning={leadCopy[state]}
                        />
                      ),
                  )}
                </div>
              ) : null}
              {ready && !reconnect && summary.earlier > 0 ? (
                <form action={sendEarlier}>
                  <input type="hidden" name="generation" value={connection.generation} />
                  <Button type="submit" variant="secondary">
                    Send my earlier people ({summary.earlier})
                  </Button>
                </form>
              ) : null}
              <form action={disconnect}>
                <input type="hidden" name="generation" value={connection.generation} />
                <Button type="submit" variant="ghost">
                  Disconnect
                </Button>
              </form>
            </>
          ) : (
            <p className="text-ink-2 text-sm">
              Send new contacts and meeting notes to HubSpot.{' '}
              <Link href="/privacy" className="underline">
                Privacy notice
              </Link>
            </p>
          )}
        </div>
      </div>
    </PageSlide>
  );
}
