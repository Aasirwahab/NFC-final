import { createHash } from 'node:crypto';
import { CrmError, MAX_RETRY_AFTER_SECONDS } from '@/lib/http/crm-api';
import type { Json } from '@/lib/db/types';
import type { JobHandler } from '@/lib/jobs/types';
import { retryDelaySeconds } from '@/lib/jobs/backoff';
import { decryptTokens } from './crypto';
import type { ContactProperties, CrmProvider, CrmRecords, Tokens } from './providers';
import type { Work } from './types';

class Stale extends Error {}
class CredentialsBusy extends Error {}
class UncertainNote extends Error {}
class RecordChanged extends Error {}

export type CrmWorkerStore = {
  read(): Promise<Work | null>;
  progress(version: string | null, change: Json): Promise<boolean>;
  refresh(cipher: string, refresh: () => Promise<Tokens>): Promise<Tokens | null>;
  reconnect(cipher: string): Promise<void>;
};

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => entities[char]!);

export function meetingNote(facts: Work['facts'], meeting: Work['facts']['meetings'][number]) {
  const reference = 'INSIGNAR meeting ' + digest(meeting.id);
  const lines = [
    meeting.event && 'Event: ' + meeting.event,
    'Date: ' + meeting.date.slice(0, 10),
    meeting.topics?.length && 'Topics: ' + meeting.topics.join(', '),
    facts.nextStep && 'Agreed next step: ' + facts.nextStep,
    'Follow-up: ' + facts.status,
    reference,
  ].filter((line): line is string => Boolean(line));
  return { reference, body: lines.map((line) => '<p>' + escape(line) + '</p>').join('') };
}

function contactProperties(facts: Work['facts']): ContactProperties {
  const [first, ...last] = facts.name.split(/\s+/);
  return {
    // A blank name must never replace the one HubSpot already has.
    ...(first ? { firstname: first } : {}),
    ...(last.length ? { lastname: last.join(' ') } : {}),
    ...(facts.company?.trim() ? { company: facts.company.trim() } : {}),
    ...(facts.phone?.trim() ? { phone: facts.phone.trim() } : {}),
    ...(facts.title?.trim() ? { jobtitle: facts.title.trim() } : {}),
  };
}

async function contactFor(
  records: CrmRecords,
  work: Work,
  save: (change: Json, version?: string | null) => Promise<void>,
) {
  const fields = contactProperties(work.facts);
  const email = work.facts.email;
  const attempt = digest(email);
  if (work.state.contact_attempt && work.state.contact_attempt !== attempt) {
    throw new RecordChanged();
  }
  let contact = await records.findContact(email);
  if (
    (work.state.contact_id && contact?.id !== work.state.contact_id) ||
    Object.values(work.state.notes).some((note) => note && contact?.id !== note.contact)
  ) {
    throw new RecordChanged();
  }
  if (!contact) {
    // A lost POST response still pins the address used for that call.
    await save({ contact_attempt: attempt });
    try {
      return { id: await records.createContact({ ...fields, email }), copied: true };
    } catch (error) {
      if (!(error instanceof CrmError) || error.reason !== 'conflict') {
        if (
          error instanceof Stale ||
          error instanceof CredentialsBusy ||
          (error instanceof CrmError && error.rejected)
        ) {
          // Keep an earlier ambiguous attempt even if this call did not go out.
          if (!work.state.contact_attempt) await save({ contact_attempt: null }, null);
        }
        throw error;
      }
      contact = await records.findContact(email);
      if (!contact) throw new CrmError('retry');
    }
  }
  const blanks = Object.fromEntries(
    Object.entries(fields).filter(([key]) => !contact.properties[key]?.trim()),
  );
  const copied = Object.keys(blanks).length > 0;
  if (copied) await records.fillContact(contact.id, blanks);
  return { id: contact.id, copied };
}

async function syncRecords(
  records: CrmRecords,
  store: CrmWorkerStore,
  work: Work,
  guard: () => Promise<void>,
) {
  const save = async (change: Json, version: string | null = work.version) => {
    if (!(await store.progress(version, change))) throw new Stale();
  };
  const { id: contact, copied } = await contactFor(records, work, save);
  await save({ contact, copied }, null);

  for (const meeting of work.facts.meetings) {
    await guard();
    const { reference, body } = meetingNote(work.facts, meeting);
    const signature = digest(meeting.date + '\n' + body);
    const prior = work.state.notes[meeting.id];
    if (prior?.id && prior.digest === signature) continue;
    let noteId = prior?.id ?? (await records.findNote(contact, reference));
    if (noteId) {
      await records.updateNote(noteId, meeting.date, body);
    } else {
      // An unsuccessful read does not establish that an ambiguous POST failed.
      if (prior) throw new UncertainNote();
      await save({ notes: { [meeting.id]: { contact } } });
      try {
        noteId = await records.createNote(contact, meeting.date, body);
      } catch (error) {
        if (
          error instanceof Stale ||
          error instanceof CredentialsBusy ||
          (error instanceof CrmError && error.rejected)
        ) {
          await save({ notes: { [meeting.id]: null } }, null);
        }
        throw error;
      }
    }
    // Keep the ID of a call that left even if the rep has since edited the lead.
    // This is an update of an existing row; erasure can never recreate it.
    await save(
      { copied: true, notes: { [meeting.id]: { contact, id: noteId, digest: signature } } },
      null,
    );
  }
  await save({ settle: true, reason: null, sent: true });
}

export function createCrmHandler(deps: {
  secret: string;
  provider: CrmProvider;
  store: (job: Parameters<JobHandler>[0]['job']) => CrmWorkerStore | null;
  now?: () => number;
  random?: () => number;
}): JobHandler {
  return async (context) => {
    const store = deps.store(context.job);
    if (!store || !context.job.user_id) return;
    const userId = context.job.user_id;
    await context.step('crm', 90_000, async () => {
      const now = deps.now ?? Date.now;
      const stopAt = now() + 75_000;
      let work = await store.read();
      if (!work || work.state.settled_version === work.version) return null;
      const version = work.version;
      const payload = context.job.payload;
      if (
        (!payload ||
          typeof payload !== 'object' ||
          Array.isArray(payload) ||
          payload.version !== version) &&
        !(await store.progress(version, { started: true }))
      ) {
        return null;
      }
      const guard = async () => {
        if ((await store.read())?.version !== version) throw new Stale();
        if (now() >= stopAt) throw new CredentialsBusy();
      };
      let cipher = work.cipher;
      let tokens = decryptTokens(deps.secret, userId, work.account, cipher);
      if (!tokens) {
        await store.reconnect(cipher);
        return null;
      }
      try {
        const refresh = async () => {
          const prior = tokens!;
          const updated = await store.refresh(cipher, async () => {
            await guard();
            return deps.provider.refresh(prior);
          });
          if (!updated) throw new CredentialsBusy();
          tokens = updated;
          const latest = await store.read();
          if (!latest || latest.version !== version) throw new Stale();
          cipher = latest.cipher;
          work = latest;
        };
        if (tokens.expiresAt <= now()) await refresh();
        try {
          await syncRecords(deps.provider.records(tokens.access, guard), store, work, guard);
        } catch (error) {
          if (!(error instanceof CrmError) || error.reason !== 'unauthorized') throw error;
          await refresh();
          await syncRecords(deps.provider.records(tokens.access, guard), store, work, guard);
        }
      } catch (error) {
        if (error instanceof Stale) return null;
        if (error instanceof CrmError && error.reason === 'unauthorized') {
          await store.reconnect(cipher);
          return null;
        }
        if (
          error instanceof RecordChanged ||
          (error instanceof CrmError && ['refused', 'missing', 'conflict'].includes(error.reason))
        ) {
          const reason =
            error instanceof RecordChanged || error.reason === 'missing'
              ? 'record_changed'
              : 'refused';
          await store.progress(version, { settle: true, reason });
          return null;
        }
        if (
          error instanceof CrmError ||
          error instanceof UncertainNote ||
          error instanceof CredentialsBusy
        ) {
          const timestamp = now();
          const sameVersion = work.state.retry_version === version;
          const startedAt =
            sameVersion && work.state.retry_started_at
              ? Date.parse(work.state.retry_started_at)
              : timestamp;
          const remaining = Math.ceil(
            (startedAt + MAX_RETRY_AFTER_SECONDS * 1000 - timestamp) / 1000,
          );
          if (remaining <= 0) {
            await store.progress(version, { settle: true, reason: 'no_answer' });
            return null;
          }
          const attempt = sameVersion ? work.state.failures + 1 : 1;
          const change = {
            retry: new Date(startedAt).toISOString(),
            ...(error instanceof UncertainNote ? { reason: 'note_uncertain' } : {}),
          };
          if (!(await store.progress(version, change))) return null;
          const backoff = retryDelaySeconds(attempt, deps.random ?? Math.random);
          const delay =
            error instanceof CredentialsBusy
              ? Math.min(300, Math.ceil(backoff / 4))
              : Math.max(backoff, error instanceof CrmError ? error.delay : 0);
          context.defer(Math.min(remaining, delay));
        }
        throw error;
      }
      return null;
    });
  };
}
