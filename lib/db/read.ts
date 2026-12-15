/**
 * Reading a Supabase result without confusing "failed" with "not found".
 *
 * A destructured `{ data }` throws the error away, so a database blip looks like
 * a missing row. These helpers keep the two apart: no row is `null` (or `[]`),
 * a failed read throws a `DbReadError`. PURE: no client, no environment.
 */

type ReadResult = { data: unknown; error: { message: string } | null };

/** A database read that failed. Not the same as a row that does not exist. */
export class DbReadError extends Error {
  readonly label: string;

  constructor(label: string, message: string) {
    super(`${label} failed: ${message}`);
    this.name = 'DbReadError';
    this.label = label;
  }
}

/** One row (or a count, or an auth user): the value, `null` when absent, or a throw. */
export function readOne<R extends ReadResult>(label: string, result: R): R['data'] {
  if (result.error) throw new DbReadError(label, result.error.message);
  return result.data;
}

/** Many rows: the rows, `[]` when there are none, or a throw. */
export function readMany<R extends ReadResult>(label: string, result: R): NonNullable<R['data']> {
  if (result.error) throw new DbReadError(label, result.error.message);
  return (result.data ?? []) as NonNullable<R['data']>;
}
