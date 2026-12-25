import { readBytesCapped } from '@/lib/http/body';

type ObjectMap = Record<string, unknown>;
const object = (v: unknown): v is ObjectMap => !!v && typeof v === 'object' && !Array.isArray(v);
const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
export type Tool = {
  name: string;
  description: string;
  permission: string;
  readOnly: boolean;
  properties: ObjectMap;
  accepts: (args: ObjectMap) => boolean;
  run: (args: ObjectMap) => Promise<unknown>;
};
export function reply(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer',
      ...(status === 405 ? { Allow: 'POST' } : {}),
    },
  });
}

type Access = { permissions: ReadonlySet<string>; tools: Tool[] };
export async function serveMcp(
  request: Request,
  options: {
    origin: string;
    name: string;
    limit: () => Promise<boolean>;
    authorize: () => Promise<Access | null>;
  },
) {
  if (request.method !== 'POST') return reply(405);
  const h = request.headers;
  if (h.has('origin') && h.get('origin') !== options.origin) return reply(403);
  const version = h.get('mcp-protocol-version');
  if (version !== null && !versions.includes(version)) return reply(400);
  if (h.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return reply(415);
  const accept = h.get('accept') ?? '*/*';
  if (!accept.includes('application/json') && !accept.includes('*/*')) return reply(406);
  let id: string | number | null = null;
  const error = (code: number, message: string, status = 200) =>
    reply(status, { jsonrpc: '2.0', id, error: { code, message } });
  const result = (result: unknown) => reply(200, { jsonrpc: '2.0', id, result });
  let operation = 'request';
  try {
    if (!(await options.limit())) return reply(429);
    const bytes = await readBytesCapped(request, 32768);
    if (!bytes) return reply(413);
    const access = await options.authorize();
    if (!access) return reply(401);
    let msg: unknown;
    try {
      msg = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      return error(-32700, 'Parse error', 400);
    }
    if (
      !object(msg) ||
      msg.jsonrpc !== '2.0' ||
      typeof msg.method !== 'string' ||
      ('id' in msg && typeof msg.id !== 'string' && typeof msg.id !== 'number')
    )
      return error(-32600, 'Invalid request', 400);
    if (msg.id === undefined) return reply(202);
    id = msg.id as string | number;
    const p = msg.params === undefined ? {} : msg.params;
    const invalid = () => error(-32602, 'Invalid params');
    if (!object(p)) return invalid();
    const tools = access.tools.filter((t) => access.permissions.has(t.permission));
    switch (msg.method) {
      case 'initialize':
        if (
          typeof p.protocolVersion !== 'string' ||
          !object(p.capabilities) ||
          !object(p.clientInfo) ||
          typeof p.clientInfo.name !== 'string' ||
          typeof p.clientInfo.version !== 'string'
        )
          return invalid();
        return result({
          protocolVersion: versions.includes(p.protocolVersion) ? p.protocolVersion : versions[0],
          capabilities: { tools: {} },
          serverInfo: { name: options.name, version: '1.0.0' },
        });
      case 'ping':
        return result({});
      case 'tools/list':
        return result({
          tools: tools.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: { type: 'object', properties: t.properties, additionalProperties: false },
            annotations: {
              readOnlyHint: t.readOnly,
              destructiveHint: false,
              idempotentHint: true,
              openWorldHint: false,
            },
          })),
        });
      case 'tools/call': {
        const tool = tools.find((t) => t.name === p.name);
        const args = p.arguments === undefined ? {} : p.arguments;
        if (!tool || !object(args) || !tool.accepts(args)) return invalid();
        operation = tool.name;
        const value = await tool.run(args);
        if (!value)
          return result({
            isError: true,
            content: [{ type: 'text', text: 'Access ended. Return to INSIGNAR.' }],
          });
        return result({ content: [{ type: 'text', text: JSON.stringify(value) }] });
      }
      default:
        return error(-32601, 'Method not found');
    }
  } catch {
    return error(-32603, 'Internal error', 500);
  } finally {
    console.info(JSON.stringify({ event: 'mcp', server: options.name, operation }));
  }
}
