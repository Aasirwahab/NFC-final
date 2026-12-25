import { z } from 'zod';

const note = z
  .object({
    contact: z.string(),
    id: z.string().optional(),
    digest: z.string().optional(),
  })
  .nullable();

export const workSchema = z.object({
  version: z.string(),
  account: z.string(),
  cipher: z.string(),
  state: z.object({
    contact_id: z.string().nullable(),
    contact_attempt: z.string().nullable(),
    notes: z.record(z.string(), note),
    settled_version: z.string().nullable(),
    retry_version: z.string().nullable(),
    retry_started_at: z.string().nullable(),
    failures: z.number(),
  }),
  facts: z.object({
    email: z.string(),
    name: z.string(),
    company: z.string().nullable(),
    phone: z.string().nullable(),
    title: z.string().nullable(),
    nextStep: z.string().nullable(),
    status: z.enum(['waiting', 'sent', 'replied', 'booked', 'stopped']),
    meetings: z.array(
      z.object({
        id: z.string(),
        event: z.string().nullable(),
        date: z.string(),
        topics: z.array(z.string()).nullable(),
      }),
    ),
  }),
});

export type Work = z.infer<typeof workSchema>;

export const leadState = z.enum([
  'email',
  'reconnect',
  'sent',
  'waiting',
  'refused',
  'record_changed',
  'note_uncertain',
  'no_answer',
  'failed',
]);

export const summarySchema = z.object({
  connection: z
    .object({ status: z.enum(['connected', 'reconnect']), generation: z.string() })
    .nullable(),
  copied: z.boolean(),
  earlier: z.number(),
  sent: z.number(),
  needsEmail: z.number(),
  leads: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      state: leadState.nullable(),
      sent: z.boolean(),
      earlier: z.boolean(),
      job_title: z.string().nullable(),
      next_step: z.string().nullable(),
    }),
  ),
});

export const leadCopy: Record<z.infer<typeof leadState>, string> = {
  email: 'Needs an email',
  reconnect: 'Reconnect HubSpot',
  sent: 'In HubSpot',
  waiting: 'Waiting for HubSpot',
  refused: 'HubSpot declined this update',
  record_changed: 'Check this contact in HubSpot',
  note_uncertain: 'Check for the meeting note in HubSpot',
  no_answer: 'HubSpot did not answer',
  failed: 'HubSpot sync could not finish',
};
