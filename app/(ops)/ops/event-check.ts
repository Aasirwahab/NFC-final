import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { visionModel } from '@/lib/ai/models';
import { modelSettings, openRouterReasoning } from '@/lib/ai/registry';
import { readCard } from '@/lib/capture/card';
import { createDecisionClient } from '@/lib/decisions/client';
import { env } from '@/lib/env';
import { callFixedApi } from '@/lib/http/fixed-api';
import { probeSearch, searchProbeTargets, type CheckResult } from '@/lib/search/server';

async function checkDecision(): Promise<string | null> {
  const { id, thinking } = modelSettings('decision');
  if (
    !(env.DECISION_ENABLED ?? env.JEV_ENABLED) ||
    env.MODEL_PROVIDER !== 'openrouter' ||
    !env.MODEL_API_KEY ||
    id === 'mock'
  )
    return 'Not configured';
  const reasoning = openRouterReasoning(thinking);
  const client = createDecisionClient(
    (body) =>
      callFixedApi({
        url:
          env.DECISION_API === 'v1'
            ? 'https://openrouter.ai/api/v1/decisions'
            : 'https://openrouter.ai/api/alpha/decisions',
        headers: { authorization: `Bearer ${env.MODEL_API_KEY}` },
        body: {
          ...body,
          provider: { zdr: true, data_collection: 'deny' },
          ...(reasoning ? { reasoning } : {}),
        },
        timeoutMs: 2_500,
      }),
    { model: id },
  );
  const answer = await client.yes({
    state: 'Orbit Teacups makes ceramic cups.',
    question: 'Does this company make cups?',
  });
  return answer !== null && answer >= 0.5 ? null : 'No valid decision';
}

async function checkScan(): Promise<string | null> {
  const vision = visionModel();
  if (!vision) return 'Not configured';
  const jpeg = await readFile(join(process.cwd(), 'app', '(ops)', 'ops', 'event-check-card.jpg'));
  const fields = await readCard({ model: vision.model, jpeg });
  return fields.name?.toLowerCase().includes('mira starling') ? null : 'Card text not read';
}

async function check(label: string, run: () => Promise<string | null>): Promise<CheckResult> {
  const at = Date.now();
  const problem = await run().catch(() => 'Check failed');
  return { label, ok: problem === null, ms: Date.now() - at, reason: problem ?? 'Answered' };
}

export function checkEvent(): Promise<CheckResult[]> {
  const targets = searchProbeTargets();
  const search = targets.length
    ? targets.map(probeSearch)
    : [Promise.resolve({ label: 'Search', ok: false, ms: 0, reason: 'Not configured' })];
  return Promise.all([...search, check('Decision', checkDecision), check('Card scan', checkScan)]);
}
