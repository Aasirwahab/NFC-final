import 'server-only';
import { batchPreview, batchReason, type BatchItem } from './batch';
import { autopilotDeps } from './deps';
import type { AutopilotView } from './view';

export async function loadBatchReview(
  userId: string,
  view: AutopilotView | null,
): Promise<BatchItem[]> {
  if (!view?.settings.enabled || view.settings.paused || view.connection?.status !== 'connected')
    return [];
  const candidates = view.needs.filter((item) => item.kind === 'first' && batchReason(item.reason));
  if (!candidates.length) return [];
  const deps = autopilotDeps();
  const previews: BatchItem[] = [];
  for (let start = 0; start < candidates.length; start += 12) {
    const reads = await Promise.allSettled(
      candidates.slice(start, start + 12).map(async (item) => {
        const facts = await deps.store.facts(item.sessionId, userId, 'first');
        const preview = facts && batchPreview(facts, deps);
        return preview?.version === item.version ? { ...preview, name: item.name } : null;
      }),
    );
    for (const read of reads) {
      if (read.status === 'fulfilled' && read.value) previews.push(read.value);
    }
  }
  return previews;
}
