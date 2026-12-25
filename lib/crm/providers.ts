import { z } from 'zod';
import { CrmError, retryAfterSeconds, type CrmHttp } from '@/lib/http/crm-api';

const OAUTH_HOST = 'https://api.hubspot.com';
const CRM_HOST = 'https://api.hubapi.com';
const OAUTH = '/oauth/2026-09/token';
const OBJECTS = '/crm/objects/2026-09';
const SCOPES = ['crm.objects.contacts.read', 'crm.objects.contacts.write'];
const PROPERTIES = ['firstname', 'lastname', 'company', 'jobtitle', 'phone'] as const;

export type ContactProperties = Partial<Record<(typeof PROPERTIES)[number] | 'email', string>>;
type Contact = { id: string; properties: Partial<Record<string, string | null>> };
export type Tokens = { access: string; refresh: string; expiresAt: number; account: string };
export type CrmProvider = {
  authorize(state: string, redirectUri: string): string;
  exchange(code: string, redirectUri: string): Promise<Tokens>;
  refresh(tokens: Tokens): Promise<Tokens>;
  revoke(tokens: Tokens): Promise<void>;
  records(access: string, guard: () => Promise<void>): CrmRecords;
};

export type CrmRecords = {
  findContact(email: string): Promise<Contact | null>;
  createContact(properties: ContactProperties): Promise<string>;
  fillContact(id: string, properties: ContactProperties): Promise<void>;
  findNote(contact: string, reference: string): Promise<string | null>;
  createNote(contact: string, date: string, body: string): Promise<string>;
  updateNote(id: string, date: string, body: string): Promise<void>;
};

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().positive(),
  hub_id: z.union([z.string(), z.number().int().positive()]).transform(String).optional(),
  scopes: z.array(z.string()).optional(),
});
const recordId = z.object({ id: z.string().regex(/^\d+$/) });
const contactSchema = recordId.extend({ properties: z.record(z.string(), z.string().nullable()) });
const identifier = z
  .union([z.string(), z.number().int()])
  .transform(String)
  .pipe(z.string().regex(/^\d+$/));
const associations = z.object({
  results: z.array(
    z.union([
      z.object({ toObjectId: identifier }).transform((record) => record.toObjectId),
      z.object({ id: identifier }).transform((record) => record.id),
    ]),
  ),
  paging: z
    .object({
      next: z.object({ after: z.union([z.string(), z.number()]).transform(String) }).optional(),
    })
    .optional(),
});
const notes = z.object({
  results: z.array(
    recordId.extend({ properties: z.object({ hs_note_body: z.string().nullable() }) }),
  ),
});
const oauthError = z.object({ error: z.string().optional(), status: z.string().optional() });

function decode<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new CrmError('retry');
  return result.data;
}

function accepted(answer: Awaited<ReturnType<CrmHttp>>) {
  const { status, json, retryAfter } = answer;
  if (status >= 200 && status < 300) return json;
  if (status === 401) throw new CrmError('unauthorized', 0, true);
  if (status === 404) throw new CrmError('missing', 0, true);
  if (status === 409) throw new CrmError('conflict', 0, true);
  if (status === 429 || status === 423 || status === 477) {
    throw new CrmError(
      'retry',
      Math.max(status === 423 ? 2 : 0, retryAfterSeconds(retryAfter)),
      true,
    );
  }
  if (status === 408 || status >= 500) throw new CrmError('retry', retryAfterSeconds(retryAfter));
  throw new CrmError('refused', 0, status >= 400 && status < 500);
}

export function hubspot(http: CrmHttp, client: { id: string; secret: string }): CrmProvider {
  const form = (path: string, fields: Record<string, string>) =>
    http({
      url: OAUTH_HOST + path,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...fields,
        client_id: client.id,
        client_secret: client.secret,
      }).toString(),
    });

  async function token(fields: Record<string, string>, previous?: Tokens): Promise<Tokens> {
    const answer = await form(OAUTH, fields);
    const error = oauthError.safeParse(answer.json);
    if (
      previous &&
      (answer.status === 401 ||
        answer.status === 403 ||
        (answer.status === 400 &&
          error.success &&
          (error.data.error === 'invalid_grant' || error.data.status === 'BAD_REFRESH_TOKEN')))
    ) {
      throw new CrmError('unauthorized');
    }
    const result = decode(tokenSchema, accepted(answer));
    const account = result.hub_id ?? previous?.account;
    const refresh = result.refresh_token ?? previous?.refresh;
    if (
      !account ||
      !/^\d+$/.test(account) ||
      !refresh ||
      (previous && account !== previous.account) ||
      ((!previous || result.scopes) && !SCOPES.every((scope) => result.scopes?.includes(scope)))
    ) {
      throw new CrmError('unauthorized');
    }
    return {
      account,
      refresh,
      access: result.access_token,
      expiresAt: Date.now() + result.expires_in * 1000,
    };
  }

  return {
    authorize(state, redirectUri) {
      const url = new URL('https://app.hubspot.com/oauth/authorize');
      url.search = new URLSearchParams({
        client_id: client.id,
        redirect_uri: redirectUri,
        scope: ['oauth', ...SCOPES].join(' '),
        state,
      }).toString();
      return url.toString();
    },
    exchange: (code, redirect_uri) =>
      token({ grant_type: 'authorization_code', code, redirect_uri }),
    refresh: (previous) =>
      token({ grant_type: 'refresh_token', refresh_token: previous.refresh }, previous),
    async revoke(tokens) {
      accepted(
        await form(OAUTH + '/revoke', { token_type_hint: 'refresh_token', token: tokens.refresh }),
      );
    },
    records(access, guard) {
      const call = async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => {
        const request = {
          method,
          url: CRM_HOST + OBJECTS + path,
          headers: { authorization: 'Bearer ' + access, 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        };
        await guard();
        return accepted(await http(request));
      };
      return {
        async findContact(email) {
          const query = new URLSearchParams({
            idProperty: 'email',
            properties: PROPERTIES.join(','),
          });
          try {
            return decode(
              contactSchema,
              await call('GET', '/contacts/' + encodeURIComponent(email) + '?' + query),
            );
          } catch (error) {
            if (error instanceof CrmError && error.reason === 'missing') return null;
            throw error;
          }
        },
        async createContact(properties) {
          return decode(recordId, await call('POST', '/contacts', { properties })).id;
        },
        async fillContact(id, properties) {
          await call('PATCH', '/contacts/' + id, { properties });
        },
        async findNote(contact, reference) {
          let after: string | undefined;
          const seen = new Set<string>();
          const readIds = new Set<string>();
          do {
            const query = new URLSearchParams({ limit: '100' });
            if (after) query.set('after', after);
            const links = decode(
              associations,
              await call('GET', '/contacts/' + contact + '/associations/notes?' + query),
            );
            const ids = [...new Set(links.results)].filter((id) => !readIds.has(id));
            if (ids.length) {
              const page = decode(
                notes,
                await call('POST', '/notes/batch/read', {
                  properties: ['hs_note_body'],
                  inputs: ids.map((id) => ({ id })),
                }),
              );
              const found = page.results.find(({ properties }) =>
                properties.hs_note_body?.includes(reference),
              );
              if (found) return found.id;
              // A partial or still-indexing batch is not proof of absence.
              const returned = new Set(page.results.map(({ id }) => id));
              if (returned.size !== ids.length || ids.some((id) => !returned.has(id)))
                throw new CrmError('retry');
              ids.forEach((id) => readIds.add(id));
            }
            after = links.paging?.next?.after;
            if (after && seen.has(after)) throw new CrmError('retry');
            if (after) seen.add(after);
          } while (after);
          return null;
        },
        async createNote(contact, date, body) {
          return decode(
            recordId,
            await call('POST', '/notes', {
              properties: { hs_timestamp: date, hs_note_body: body },
              associations: [
                {
                  to: { id: contact },
                  types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }],
                },
              ],
            }),
          ).id;
        },
        async updateNote(id, date, body) {
          await call('PATCH', '/notes/' + id, {
            properties: { hs_timestamp: date, hs_note_body: body },
          });
        },
      };
    },
  };
}
