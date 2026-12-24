import { it, expect, vi, beforeEach } from 'vitest';
import { POST, GET } from '@/app/api/setup-agent/[token]/route';
import { serveMcp } from '@/lib/mcp/core';
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), limit: vi.fn(), enabled: true }));
vi.mock('@/lib/env', () => ({
  env: {
    NEXT_PUBLIC_APP_URL: 'https://app.example',
    ONBOARDING_ENABLED: true,
    get SETUP_AGENT_ENABLED() {
      return mocks.enabled;
    },
  },
}));
vi.mock('@/lib/db/service', () => ({ serviceClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/lib/security/rate-limit', () => ({
  checkRateLimit: mocks.limit,
  clientIp: () => 'local',
}));
const token = 'a'.repeat(64);
const req = (body: unknown, headers = {}) =>
  new Request('https://app.example/api/setup-agent/' + token, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const post = (body: unknown, headers = {}) =>
  POST(req(body, headers), { params: Promise.resolve({ token }) });
const rpc = async (method: string, params: object = {}) =>
  (await post({ jsonrpc: '2.0', method, params, id: 0 })).json();
beforeEach(() => {
  mocks.enabled = true;
  mocks.limit.mockReset().mockResolvedValue({ allowed: true });
  mocks.rpc.mockReset().mockResolvedValue({ data: { seed: { name: 'Jo' }, draft: {} } });
});
it('negotiates versions, accepts notifications and has no stream', async () => {
  const params = {
    protocolVersion: '2025-06-18',
    clientInfo: { name: 'test', version: '1' },
    capabilities: {},
  };
  expect((await rpc('initialize', params)).result.protocolVersion).toBe(params.protocolVersion);
  expect(
    (await rpc('initialize', { ...params, protocolVersion: 'unknown' })).result.protocolVersion,
  ).toBe('2025-11-25');
  expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
  expect(await rpc('ping')).toEqual({ id: 0, jsonrpc: '2.0', result: {} });
  expect(GET().status).toBe(405);
  expect((await post({}, { 'mcp-protocol-version': 'unknown' })).status).toBe(400);
  expect((await (await post('invalid')).json()).error.code).toBe(-32700);
  expect((await rpc('other')).error.code).toBe(-32601);
});
it('rejects disabled, cross-origin, large and throttled calls before storage', async () => {
  mocks.enabled = false;
  expect((await post({})).status).toBe(404);
  mocks.enabled = true;
  expect((await post({}, { origin: 'https://other.example' })).status).toBe(403);
  expect((await post('x'.repeat(32769))).status).toBe(413);
  mocks.limit.mockResolvedValue({ allowed: false });
  expect((await post({})).status).toBe(429);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it('can only submit setup fields to the draft RPC and never logs the link or content', async () => {
  const audit = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    const tools = (await rpc('tools/list')).result.tools;
    expect(tools.map((t: { name: string }) => t.name)).toEqual(['get_setup', 'fill_setup']);
    expect(tools[0].annotations.readOnlyHint).toBe(true);
    const targets = [
      'leads',
      'messages',
      'mailboxes',
      'cards',
      'pages',
      'account',
      'billing',
      'approve_setup',
      'setup_link',
      'user_id',
    ];
    for (const name of targets) expect((await rpc('tools/call', { name })).error.code).toBe(-32602);
    const args = {
      ...Object.fromEntries(targets.map((k) => [k, 'bad'])),
      role: 'Designer',
      linkedin: 'linkedin.com/in/demo-rep',
      booking_link: 'javascript:bad',
    };
    const result = await rpc('tools/call', { name: 'fill_setup', arguments: args });
    expect(JSON.parse(result.result.content[0].text).accepted).toEqual(['role', 'linkedin']);
    expect(mocks.rpc).toHaveBeenLastCalledWith('setup_agent', {
      p_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
      p_patch: { role: 'Designer', linkedin: 'https://www.linkedin.com/in/demo-rep' },
    });
    for (const [name, data] of mocks.rpc.mock.calls) {
      expect(name).toBe('setup_agent');
      expect(data.p_hash).not.toBe(token);
    }
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/Designer|aaaaaaa|javascript/);
  } finally {
    audit.mockRestore();
  }
});
it('requires the specific tool permission even if another tool is registered', async () => {
  const run = vi.fn();
  const res = await serveMcp(
    req({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'daily' } }),
    {
      name: 'test',
      origin: 'https://app.example',
      limit: async () => true,
      authorize: async () => ({
        permissions: new Set(['setup:read']),
        tools: [
          {
            name: 'daily',
            description: '',
            permission: 'daily:read',
            properties: {},
            accepts: () => true,
            run,
            readOnly: true,
          },
        ],
      }),
    },
  );
  expect((await res.json()).error.code).toBe(-32602);
  expect(run).not.toHaveBeenCalled();
  expect(res.headers.get('cache-control')).toContain('no-store');
});
