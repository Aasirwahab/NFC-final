import 'server-only';
import { env } from '@/lib/env';

/** On only with the switch AND a token. Off: nothing is queued, stored, read or shown. */
export const personEnrichOn = () => env.PERSON_ENRICH_ENABLED && Boolean(env.APIFY_TOKEN);
