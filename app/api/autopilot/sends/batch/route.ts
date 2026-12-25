import { after } from 'next/server';
import { kickWorkers } from '@/lib/jobs/kick';
import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { BATCH_LIMIT } from '@/lib/autopilot/batch';
import { approveBatch } from '@/lib/autopilot/service';
import { env } from '@/lib/env';
import { sameOrigin } from '@/lib/security/origin';

const schema = z
  .object({
    rows: z
      .array(
        z
          .object({
            sessionId: z.uuid(),
            version: z.number().int().positive(),
            key: z.string().regex(/^[a-f0-9]{64}$/),
            exclude: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(BATCH_LIMIT),
  })
  .strict();

const submit = withRep(async (rep, request) => {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success || parsed.data.rows.every(({ exclude }) => exclude))
    return fail('invalid_request', 400);
  const result = await approveBatch(rep.userId, parsed.data.rows);
  after(() => kickWorkers().catch(() => console.error('autopilot worker kick deferred')));
  return json(result);
});

export async function POST(request: Request) {
  return env.AUTOPILOT_ENABLED ? submit(request) : fail('not_found', 404);
}
