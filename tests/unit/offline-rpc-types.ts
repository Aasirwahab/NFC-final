import type { Database } from '@/lib/db/types';
import type { SupabaseClient } from '@supabase/supabase-js';

export function checkSaveOverloads(db: SupabaseClient<Database>) {
  const common = { p_session_id: 'session', p_user_id: 'owner', p_details: {}, p_enqueue: false };
  db.rpc('save_session_details', common);
  db.rpc('save_session_details', { ...common, p_expected_revision: 0, p_offline_save_id: 'token' });
  // @ts-expect-error The revision and token are required together.
  db.rpc('save_session_details', { ...common, p_expected_revision: 0 });
  // @ts-expect-error The token cannot be passed on its own either.
  db.rpc('save_session_details', { ...common, p_offline_save_id: 'token' });
}
