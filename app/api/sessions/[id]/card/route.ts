import { z } from 'zod';
import { fail, json, readJson, withRep } from '@/lib/api';
import { serviceClient } from '@/lib/db/service';
import { isUuid } from '@/lib/domain/ids';
import { isValidCode, normaliseCode } from '@/lib/domain/codes';

const errors = {
  session_not_found: ['This lead is no longer available.', 404],
  card_not_found: ['That card number was not found in your cards.', 404],
  physical_card_required: ['Choose a physical card. My QR is separate.', 409],
  lead_has_card: ['This lead already has a card.', 409],
  card_voided: ['This card was voided. Choose another card.', 409],
  card_already_assigned: ['This card is already in use. Choose another card.', 409],
} as const;

export const POST = withRep(
  async (rep, request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!isUuid(id)) return fail('not_found', 404);
    const body = z.object({ code: z.string().max(40) }).safeParse(await readJson(request));
    const code = body.success ? normaliseCode(body.data.code) : '';
    if (!isValidCode(code))
      return fail('invalid_request', 400, {
        issues: [{ message: 'Enter the 8-character number on the card.' }],
      });

    const { error } = await serviceClient().rpc('connect_lead_card', {
      p_session_id: id,
      p_user_id: rep.userId,
      p_code: code,
    });
    if (error) {
      for (const [key, [message, status]] of Object.entries(errors)) {
        if (error.message === key) return fail(key, status, { issues: [{ message }] });
      }
      throw new Error(`connect_lead_card failed: ${error.message}`);
    }
    return json({ id });
  },
);
