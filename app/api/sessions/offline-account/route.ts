import { json, withRep } from '@/lib/api';

export const GET = withRep(async (rep) =>
  json({ owner: rep.userId }, { headers: { 'Cache-Control': 'no-store' } }),
);
