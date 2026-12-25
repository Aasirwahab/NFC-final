import { fail, json, readJson, withRep } from '@/lib/api';
import { mailboxConnected, saveSettings } from '@/lib/autopilot/service';
import { env } from '@/lib/env';
import { availableProviders, connectFake, disconnect } from '@/lib/mailbox';
import { sameOrigin } from '@/lib/security/origin';

const connect = withRep(async (rep, request) => {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  if (!availableProviders().includes('fake')) return fail('not_found', 404);
  await connectFake(rep.userId, rep.email);
  await mailboxConnected(rep.userId);
  const body = (await readJson(request)) as { welcome?: unknown } | null;
  if (body?.welcome === true) await saveSettings(rep.userId, { enabled: true });
  return json({ ok: true });
});

const remove = withRep(async (rep, request) => {
  if (!sameOrigin(request)) return fail('forbidden', 403);
  await disconnect(rep.userId);
  return json({ ok: true });
});

/** POST /api/autopilot/mailbox connects the test mailbox. Local and tests only: 404 anywhere else. */
export async function POST(request: Request) {
  return env.AUTOPILOT_ENABLED ? connect(request) : fail('not_found', 404);
}

/** DELETE /api/autopilot/mailbox forgets the mailbox and its tokens. Everything waiting then holds. */
export async function DELETE(request: Request) {
  return env.AUTOPILOT_ENABLED ? remove(request) : fail('not_found', 404);
}
