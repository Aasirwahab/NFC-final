import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

export const demoLeadName = 'Demo: Mira Vellin';
export const demoEventName = 'Demo: Sample Leads';
export const demoSessionPrefix = 'de601ead';

const leads = [
  [
    demoLeadName,
    'Demo: Lanternwing Lettings',
    'Tenant enquiries',
    'Enquiries sit in three inboxes.',
  ],
  [
    'Demo: Oren Fennick',
    'Demo: Brassberry Bakes',
    'Order tracking',
    'Custom orders get missed on busy weekends.',
  ],
  [
    'Demo: Tavi Quillmere',
    'Demo: Kiteglass Repairs',
    'Job scheduling',
    'Repair slots are copied by hand.',
  ],
];

const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest = (userId, label) =>
  createHash('sha256').update(`insignar-demo:${userId}:${label}`).digest('hex');

function demoId(userId, label, prefix) {
  const hash = digest(userId, label);
  return `${prefix ?? hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** @param {{ SUPABASE_URL?: string, SUPABASE_SERVICE_ROLE_KEY?: string }} env */
export async function runDemoSeed(args, env = process.env, fetchImpl = fetch, log = console.log) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        'user-id': { type: 'string' },
        'confirm-user-id': { type: 'string' },
        production: { type: 'boolean' },
        remove: { type: 'boolean' },
        yes: { type: 'boolean' },
      },
    }));
  } catch {
    throw new Error(
      'Usage: seed-demo.mjs --user-id <uuid> [--remove] [--production --confirm-user-id <uuid>] [--yes]',
    );
  }
  const userId = values['user-id']?.toLowerCase();
  if (!userId || !uuidPattern.test(userId)) throw new Error('--user-id must be a UUID.');

  let url;
  try {
    url = new URL(env.SUPABASE_URL ?? '');
  } catch {
    throw new Error('Set SUPABASE_URL to a valid HTTP(S) URL.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw new Error('SUPABASE_URL must be an HTTP(S) origin.');
  }
  if (
    !['localhost', '127.0.0.1'].includes(url.hostname) &&
    (!values.production || values['confirm-user-id']?.toLowerCase() !== userId)
  ) {
    throw new Error(
      'Non-local URLs require --production and --confirm-user-id matching --user-id.',
    );
  }
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('Set SUPABASE_SERVICE_ROLE_KEY.');

  log(
    `Dry run for rep ${userId} on a ${['localhost', '127.0.0.1'].includes(url.hostname) ? 'local' : 'non-local'} Supabase project.`,
  );
  log(
    `${values.remove ? 'Remove' : 'Seed'} ${leads.map(([name]) => name).join(', ')} and their demo event, card and profile.`,
  );
  if (!values.yes) {
    log('Add --yes to apply.');
    return;
  }

  const db = createClient(url.href, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetchImpl(input, { ...init, redirect: 'error' }) },
  });

  const check = async (operation, query) => {
    const { data, error } = await query;
    if (error) throw new Error(`${operation} failed.`);
    return data;
  };
  const profile = await check(
    'Profile lookup',
    db.from('profiles').select('id').eq('id', userId).maybeSingle(),
  );
  if (!profile) throw new Error('No profile exists for that user ID.');

  const ids = leads.map((_, index) => demoId(userId, `lead-${index}`, demoSessionPrefix));
  const eventId = demoId(userId, 'event');
  const cardId = demoId(userId, 'card');

  if (values.remove) {
    for (const [table, rowIds] of [
      ['sessions', ids],
      ['cards', [cardId]],
      ['events', [eventId]],
    ]) {
      await check(
        `Remove demo ${table}`,
        db.from(table).delete().eq('user_id', userId).in('id', rowIds),
      );
    }
    log('Demo leads removed.');
    return;
  }

  // Ignore existing rows so a rerun keeps the original capture dates and rep edits.
  const insert = (table, rows) =>
    check(
      `Seed demo ${table}`,
      db.from(table).upsert(rows, { onConflict: 'id', ignoreDuplicates: true }),
    );
  await insert('events', {
    id: eventId,
    user_id: userId,
    name: demoEventName,
    next_card_sequence: 4,
  });
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const code = Array.from(
    Buffer.from(digest(userId, 'card-code').slice(0, 16), 'hex'),
    (byte) => alphabet[byte % alphabet.length],
  ).join('');
  await insert('cards', { id: cardId, user_id: userId, code, status: 'assigned' });

  const now = new Date().toISOString();
  const linkedIn = `https://www.linkedin.com/in/insignar-fictional-demo-${ids[0]}`;
  const note = 'Demo private note: prefers demos after the morning handover.';
  await insert(
    'sessions',
    leads.map(([name, company, problem, conversation], index) => ({
      id: ids[index],
      user_id: userId,
      event_id: eventId,
      card_id: index === 0 ? cardId : null,
      event_sequence_number: index + 1,
      colour_tag: ['Blue', 'Orange', 'Green'][index],
      registered_by: 'INSIGNAR demo',
      prospect_name: name,
      prospect_company: company,
      problems: [problem],
      custom_problems: conversation,
      memorable_info: index === 0 ? note : 'Demo private note: use the sample workflow.',
      details_completed_at: now,
      linkedin_url: index === 0 ? linkedIn : null,
      enrichment_status: index === 0 ? 'completed' : 'pending',
      enrichment_completed_at: index === 0 ? now : null,
      followup_outcome: index === 0 ? 'met_in_person' : null,
      details_revision: 1,
      pitch_approved_revision: index === 0 ? 1 : null,
      pitch_approved_at: index === 0 ? now : null,
      generated_pitch:
        index === 0
          ? 'Thanks for walking me through the enquiry backlog at Lanternwing Lettings. We could start by bringing one shared inbox into a single queue, then see how many messages get picked up the same day. Happy to sketch that first workflow together.'
          : null,
      research:
        index === 0
          ? {
              domain: null,
              domainSource: null,
              pages: [],
              summary: 'Fictional lettings office with a shared enquiry desk.',
              facts: ['The sample office handles enquiries across three inboxes.'],
              model: null,
              plan: {
                their_real_problem: 'New tenant enquiries lack a clear owner across three inboxes.',
                why_now: null,
                constraints: ['Keep the existing inboxes.'],
                best_service: 'Enquiry workflow automation',
                angle: 'Pilot a shared queue for one inbox and measure same-day pickups.',
                usable_context: ['Three inboxes feed one enquiry desk.'],
                never_mention: [note],
                intent: 'medium',
                next_step: 'Sketch the first workflow together.',
              },
            }
          : null,
    })),
  );
  await insert('lead_profile', {
    id: demoId(userId, 'profile'),
    session_id: ids[0],
    user_id: userId,
    url: linkedIn,
    status: 'done',
    profile_name: demoLeadName,
    fetched_at: now,
    facts: {
      title: 'Operations Lead',
      company: leads[0][1],
      headline: 'Coordinates the fictional Lanternwing enquiry desk.',
      roles: [{ title: 'Lettings Coordinator', company: 'Demo: Moonreed Homes' }],
      country: 'United Kingdom',
    },
  });
  log('Demo leads seeded.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runDemoSeed(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
