import { createHash } from 'node:crypto';
import { serviceClient } from '@/lib/db/service';
import { env } from '@/lib/env';
import { serveMcp, reply } from '@/lib/mcp/core';
import { setupTools, type Snapshot } from '@/lib/mcp/setup';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';

export const GET = () => reply(405);
export const DELETE = GET;
export const PUT = GET;
export const PATCH = GET;
export const OPTIONS = GET;
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  if (!env.ONBOARDING_ENABLED || !env.SETUP_AGENT_ENABLED) return reply(404);
  const { token } = await params;
  if (!/^[a-f0-9]{64}$/.test(token)) return reply(401);
  const hash = createHash('sha256').update(token).digest('hex');
  async function access(patch: Record<string, string>) {
    const { data, error } = await serviceClient().rpc('setup_agent', {
      p_hash: hash,
      p_patch: patch,
    });
    if (error) throw new Error('Setup unavailable');
    return data as Snapshot | null;
  }
  return serveMcp(request, {
    name: 'INSIGNAR setup',
    origin: new URL(env.NEXT_PUBLIC_APP_URL).origin,
    limit: async () =>
      (await checkRateLimit('profileMinor', 'setup-ip:' + clientIp(request.headers))).allowed &&
      (await checkRateLimit('profile', 'setup:' + hash)).allowed,
    authorize: async () => {
      const snapshot = await access({});
      if (!snapshot || snapshot.limit) return null;
      return {
        permissions: new Set(['setup:read', 'setup:draft']),
        tools: setupTools(snapshot, access),
      };
    },
  });
}
