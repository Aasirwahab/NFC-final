import 'server-only';
import { env } from '@/lib/env';
import { callCrmApi } from '@/lib/http/crm-api';
import { fakeHubSpot } from './fake';
import { hubspot } from './providers';

export const crmReady = () =>
  env.CRM_ENABLED && Boolean(env.HUBSPOT_CLIENT_ID && env.HUBSPOT_CLIENT_SECRET);
export const callbackUrl = () =>
  new URL('/api/crm/hubspot/callback', env.NEXT_PUBLIC_APP_URL).toString();
let fake: ReturnType<typeof fakeHubSpot> | undefined;

export function crmProvider() {
  if (!crmReady() || !env.HUBSPOT_CLIENT_ID || !env.HUBSPOT_CLIENT_SECRET) return null;
  const client = { id: env.HUBSPOT_CLIENT_ID, secret: env.HUBSPOT_CLIENT_SECRET };
  if (!env.CRM_FAKE) return hubspot(callCrmApi, client);
  fake ??= fakeHubSpot();
  return {
    ...hubspot(fake.http, client),
    authorize(state: string, redirect: string) {
      const url = new URL(redirect);
      url.search = new URLSearchParams({ state, code: 'local-100' }).toString();
      return url.toString();
    },
  };
}
