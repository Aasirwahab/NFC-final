import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { saveSettings } from '@/lib/autopilot/service';
import { env } from '@/lib/env';
import { sameOrigin } from '@/lib/security/origin';

const schema = z
  .object({
    enabled: z.boolean().optional(),
    paused: z.boolean().optional(),
    sendMinute: z.number().int().min(0).max(1439).optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((v) => v !== undefined));

const save = withRep(async (rep, request) => {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const result = await saveSettings(rep.userId, parsed.data);
  return result === 'ok' ? json({ ok: true }) : fail(result, 409);
});

/** POST /api/autopilot/settings { enabled?, paused?, sendMinute? }. 404 while the switch is off. */
export async function POST(request: Request) {
  return env.AUTOPILOT_ENABLED ? save(request) : fail('not_found', 404);
}
