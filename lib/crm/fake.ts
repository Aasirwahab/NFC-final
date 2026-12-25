import { CrmError, type CrmHttp } from '@/lib/http/crm-api';

type Contact = { id: string; properties: Record<string, string> };
type Note = Contact & { contact: string };
type Account = { contacts: Map<string, Contact>; notes: Map<string, Note> };
type Request = Parameters<CrmHttp>[0];

export function fakeHubSpot() {
  const accounts = new Map<string, Account>();
  const revoked = new Set<string>();
  const calls: Request[] = [];
  const account = (id = '100') => {
    let value = accounts.get(id);
    if (!value) {
      value = { contacts: new Map(), notes: new Map() };
      accounts.set(id, value);
    }
    return value;
  };
  const reply = (status: number, json: unknown = null) => ({ status, json });
  const fail = () => {
    throw new CrmError('network');
  };
  // Tests can interrupt the HTTP edge before or after the remote write.
  let intercept:
    ((request: Request, send: () => ReturnType<CrmHttp>) => ReturnType<CrmHttp>) | undefined;
  let sequence = 0;
  const http: CrmHttp = async (request) => {
    calls.push(request);
    const send = async () => {
      const url = new URL(request.url);
      const path = url.pathname;
      const { method } = request;
      if (path.startsWith('/oauth/')) {
        const form = new URLSearchParams(request.body);
        if (path.endsWith('/revoke')) {
          revoked.add(form.get('token') ?? '');
          return reply(204);
        }
        const refresh = form.get('refresh_token');
        if (refresh && revoked.has(refresh)) return reply(400, { error: 'invalid_grant' });
        const id = refresh?.split('-')[1] ?? form.get('code')?.split('-')[1];
        if (!id || !/^\d+$/.test(id)) return reply(400, { error: 'invalid_grant' });
        return reply(200, {
          hub_id: Number(id),
          access_token: 'access-' + id + '-' + ++sequence,
          refresh_token: 'refresh-' + id + '-' + sequence,
          expires_in: 1800,
          scopes: ['oauth', 'crm.objects.contacts.read', 'crm.objects.contacts.write'],
        });
      }
      const id = request.headers.authorization?.split('-')[1];
      if (!id) return reply(401);
      const { contacts, notes } = account(id);
      const parts = path.split('/').slice(4);
      const [resource, item, subresource] = parts;
      const body: {
        properties?: Record<string, string>;
        associations?: { to: { id: string } }[];
        inputs?: { id: string }[];
      } = request.body ? JSON.parse(request.body) : {};
      if (resource === 'contacts') {
        if (method === 'GET' && subresource === 'associations') {
          const offset = Number(url.searchParams.get('after') ?? 0);
          const linked = [...notes.values()].filter((note) => note.contact === item);
          return reply(200, {
            results: linked
              .slice(offset, offset + 100)
              .map((note) => ({ toObjectId: Number(note.id) })),
            paging:
              linked.length > offset + 100 ? { next: { after: String(offset + 100) } } : undefined,
          });
        }
        if (method === 'GET' && item) {
          const contact = contacts.get(decodeURIComponent(item));
          return contact ? reply(200, contact) : reply(404);
        }
        if (method === 'POST' && !item && body.properties?.email) {
          if (contacts.has(body.properties.email)) return reply(409);
          const contact = { id: String(++sequence), properties: body.properties };
          contacts.set(body.properties.email, contact);
          return reply(201, contact);
        }
        if (method === 'PATCH') {
          const contact = [...contacts.values()].find((entry) => entry.id === item);
          if (!contact) return reply(404);
          Object.assign(contact.properties, body.properties);
          return reply(200, contact);
        }
      }
      if (resource === 'notes') {
        if (item === 'batch' && method === 'POST') {
          return reply(200, {
            results: body.inputs?.flatMap(({ id }) => notes.get(id) ?? []) ?? [],
          });
        }
        if (!item && method === 'POST' && body.properties && body.associations?.[0]) {
          const note = {
            id: String(++sequence),
            properties: body.properties,
            contact: body.associations[0].to.id,
          };
          notes.set(note.id, note);
          return reply(201, note);
        }
        if (method === 'PATCH' && item) {
          const note = notes.get(item);
          if (!note) return reply(404);
          Object.assign(note.properties, body.properties);
          return reply(200, note);
        }
      }
      return reply(400);
    };
    return intercept ? intercept(request, send) : send();
  };

  return {
    http,
    account,
    calls,
    revoked,
    fail,
    intercept(value: typeof intercept) {
      intercept = value;
    },
  };
}
