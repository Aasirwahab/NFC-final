import { fail, json, readJson } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { quoteBodySchema } from '@/lib/profile/showcase-schemas';
import { withProfileWrite } from '@/lib/profile/write';

/** PUT /api/profile/showcase/quote: the rep's one customer quote (replaces any earlier). */
export const PUT = withProfileWrite(async (rep, request) => {
  const parsed = quoteBodySchema.safeParse(await readJson(request));
  if (!parsed.success) return fail('invalid_request', 400);
  const { quote, name, role, company } = parsed.data;

  const { error } = await serviceClient()
    .from('showcase_quote')
    .upsert(
      {
        user_id: rep.userId,
        quote,
        name: name ?? null,
        role: role ?? null,
        company: company ?? null,
      },
      { onConflict: 'user_id' },
    );
  if (error) throw new Error(`showcase quote save failed: ${error.message}`);
  return json({ ok: true });
});

/** DELETE /api/profile/showcase/quote */
export const DELETE = withProfileWrite(async (rep) => {
  const { error } = await serviceClient().from('showcase_quote').delete().eq('user_id', rep.userId);
  if (error) throw new Error(`showcase quote delete failed: ${error.message}`);
  return json({ ok: true });
});
