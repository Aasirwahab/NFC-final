import { z } from 'zod';

const ms = z.number().min(0).max(120_000);
const common = { total: ms, outcome: z.enum(['ok', 'error', 'empty', 'stale']) };

export const clientTimingSchema = z.discriminatedUnion('journey', [
  z.strictObject({
    ...common,
    journey: z.literal('scan'),
    steps: z.strictObject({
      qr_read: ms.optional(),
      shrink: ms.optional(),
      upload_wait: ms.optional(),
    }),
  }),
  z.strictObject({ ...common, journey: z.literal('save'), steps: z.strictObject({}) }),
]);

export type ClientTiming = z.infer<typeof clientTimingSchema>;
