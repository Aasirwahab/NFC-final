/**
 * A datetime-local value ("2026-12-20T10:00") is a wall-clock time in the browser's own zone.
 * This is the one place it becomes an instant, so the zone the field names is the zone used.
 */
export function instantFromLocalInput(value: string): string {
  return new Date(value).toISOString();
}
