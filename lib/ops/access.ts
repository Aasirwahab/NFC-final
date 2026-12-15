import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/lib/db/types';

/**
 * Staff decisions on early access requests. PURE of auth and audit: the server
 * actions check staff and write the audit row; this only talks to the table.
 */

type Db = SupabaseClient<Database>;

export type AccessRow = {
  id: string;
  name: string;
  email: string;
  role: string | null;
  ref: string | null;
  created_at: string;
  approved_at: string | null;
  approved_by: string | null;
};

export async function listAccessRequests(db: Db, limit = 500): Promise<AccessRow[]> {
  const { data, error } = await db
    .from('early_access_requests')
    .select('id, name, email, role, ref, created_at, approved_at, approved_by')
    // Waiting requests first, so a long list never hides someone to approve.
    .order('approved_at', { ascending: false, nullsFirst: true })
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`access list failed: ${error.message}`);
  return data ?? [];
}

export type ApprovalResult = {
  id: string;
  email: string;
  /** False when the row was already in the asked state: nothing to announce. */
  changed: boolean;
};

/** Returns null when the row does not exist. Approving an approved row changes nothing. */
export async function setApproval(
  db: Db,
  id: string,
  approve: boolean,
  actor: string,
): Promise<ApprovalResult | null> {
  if (!approve) {
    const { data, error } = await db
      .from('early_access_requests')
      .update({ approved_at: null, approved_by: null })
      .eq('id', id)
      .select('id, email');
    if (error) throw new Error(`access update failed: ${error.message}`);
    const row = data?.[0];
    return row ? { id: row.id, email: row.email, changed: true } : null;
  }
  return approveWhere(db, 'id', id, actor);
}

/** Approves the row matching a column, only if it is still waiting. */
async function approveWhere(
  db: Db,
  column: 'id' | 'email',
  value: string,
  actor: string,
  retry = true,
): Promise<ApprovalResult | null> {
  const { data, error } = await db
    .from('early_access_requests')
    .update({ approved_at: new Date().toISOString(), approved_by: actor.slice(0, 254) })
    .eq(column, value)
    .is('approved_at', null)
    .select('id, email');
  if (error) throw new Error(`access update failed: ${error.message}`);
  const row = data?.[0];
  if (row) return { id: row.id, email: row.email, changed: true };

  // Nothing matched: no such row, a row approved already, or one that appeared (still
  // waiting) after the update ran. Only a row that is really approved counts as unchanged.
  const { data: found, error: findError } = await db
    .from('early_access_requests')
    .select('id, email, approved_at')
    .eq(column, value)
    .limit(1);
  if (findError) throw new Error(`access read failed: ${findError.message}`);
  const existing = found?.[0];
  if (!existing) return null;
  if (existing.approved_at) return { id: existing.id, email: existing.email, changed: false };
  if (!retry) return { id: existing.id, email: existing.email, changed: false };
  // Still waiting: approve it now (conditional again, so a concurrent approval wins once).
  return approveWhere(db, column, value, actor, false);
}

export const inviteSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
});

/**
 * Approves an email directly. An existing request keeps the name the person gave;
 * otherwise a new approved row is created from the staff's entry.
 */
export async function inviteByEmail(
  db: Db,
  input: { name: string; email: string },
  actor: string,
): Promise<ApprovalResult> {
  const email = input.email;
  const existing = await approveWhere(db, 'email', email, actor);
  if (existing) return existing;

  const { data, error } = await db
    .from('early_access_requests')
    .insert({
      name: input.name,
      email,
      ref: 'invited',
      approved_at: new Date().toISOString(),
      approved_by: actor.slice(0, 254),
    })
    .select('id')
    .single();
  if (error) {
    // Someone requested between the update and the insert: approve that row.
    const raced = await approveWhere(db, 'email', email, actor);
    if (raced) return raced;
    throw new Error(`invite failed: ${error.message}`);
  }
  return { id: data.id, email, changed: true };
}
