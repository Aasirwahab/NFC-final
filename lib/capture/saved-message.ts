/**
 * The line under the form after a save, from what the server really did with the pitch job.
 * `enrichment_status` comes back on the saved session: 'queued' only when a job was queued;
 * 'pending' when there was no topic; 'failed' with `daily_budget` when research was skipped
 * (lookups switched off or today's limit spent).
 */
export function savedMessage(input: {
  isCardLead: boolean;
  hasTopic: boolean;
  status?: string | null;
}): string {
  const { isCardLead, hasTopic, status } = input;
  if (!hasTopic || status === 'pending') {
    return isCardLead ? 'Saved. Add a topic to start their page.' : 'Lead saved.';
  }
  if (status === 'queued' || status === 'running') {
    return isCardLead ? 'Saved. We’re putting their page together now.' : 'Lead saved.';
  }
  if (status === 'failed') {
    return 'Saved. We did not start their page: lookups are off or today’s limit is used.';
  }
  return 'Lead saved.';
}
