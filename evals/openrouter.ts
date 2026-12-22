import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { EvalInputError, writeReport } from './report';

export async function modelKey(): Promise<string> {
  const configured = process.env.MODEL_API_KEY?.trim();
  if (configured) return configured;
  if (!process.stdin.isTTY) throw new Error('A terminal or MODEL_API_KEY is required.');

  const muted = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const prompt = createInterface({ input: process.stdin, output: muted, terminal: true });
  const cancel = new AbortController();
  prompt.once('close', () => cancel.abort());
  prompt.once('SIGINT', () => cancel.abort());
  process.stderr.write('OpenRouter key (hidden): ');
  try {
    const key = (await prompt.question('', { signal: cancel.signal })).trim();
    if (!key) throw new Error('A key is required.');
    return key;
  } finally {
    prompt.close();
    process.stderr.write('\n');
  }
}

export function requireModels(models: string[]) {
  if (!models.length || models.some((model) => !/^[\w.-]+\/[\w.:-]+$/.test(model))) {
    throw new Error('Supply one or more provider/model arguments.');
  }
}

type Failure = `http_${number}` | 'invalid_answer' | 'timeout' | 'request_error';

export type Trial<T> = {
  answer: T | null;
  latency: number | null;
  cost: number | null;
  failure: Failure | null;
  retryFailures?: Failure[];
  unavailableStatus?: number;
};

class HttpFailure extends Error {
  failures?: Partial<Record<Failure, number>>;

  constructor(
    readonly status: number,
    readonly detail?: string,
  ) {
    const explanation = status === 401 ? ' (key rejected)' : status === 402 ? ' (no credit)' : '';
    super(`OpenRouter HTTP ${status}${explanation}.`);
  }
}

export function reportEvalError(error: unknown, usage: string) {
  if (error instanceof HttpFailure) {
    console.error(error.message);
    console.error(JSON.stringify({ failures: error.failures }));
  } else if (error instanceof EvalInputError) {
    console.error(error.message);
  } else {
    console.error(usage);
  }
  process.exitCode = 1;
}

function stopsRun(status: number) {
  return status === 401 || status === 402;
}

function unavailable(status: number) {
  return [400, 403, 404, 422].includes(status);
}

export async function saveOnStop<T>(out: string | undefined, results: object[], run: Promise<T>) {
  try {
    return await run;
  } catch (error) {
    if (error instanceof HttpFailure && stopsRun(error.status)) await writeReport(out, results);
    throw error;
  }
}

function countFailures(trials: Trial<unknown>[]) {
  const failures: Partial<Record<Failure, number>> = {};
  for (const row of trials) {
    for (const failure of [...(row.retryFailures ?? []), row.failure]) {
      if (failure) failures[failure] = (failures[failure] ?? 0) + 1;
    }
  }
  return failures;
}

export async function runTrials<Item, Answer>(
  items: Item[],
  options: { callTimeoutMs: number; totalTimeoutMs: number },
  call: (
    item: Item,
    signal: AbortSignal,
    probe: boolean,
  ) => Promise<{ answer: Answer | null; cost: number | null }>,
): Promise<Trial<Answer>[]> {
  const end = performance.now() + options.totalTimeoutMs;
  const stop = new AbortController();
  const deadline = AbortSignal.any([stop.signal, AbortSignal.timeout(options.totalTimeoutMs)]);
  const results: Trial<Answer>[] = [];

  async function runItem(index: number, probe: boolean) {
    const retryFailures: Failure[] = [];
    const waits = [1000, 3000];
    while (!deadline.aborted) {
      const start = performance.now();
      const signal = AbortSignal.any([deadline, AbortSignal.timeout(options.callTimeoutMs)]);
      try {
        const result = await call(items[index]!, signal, probe);
        signal.throwIfAborted();
        return {
          ...result,
          latency: performance.now() - start,
          failure: result.answer === null ? ('invalid_answer' as const) : null,
          retryFailures,
        };
      } catch (error) {
        const http = error instanceof HttpFailure ? error : undefined;
        const failure: Failure = http
          ? `http_${http.status}`
          : signal.aborted
            ? 'timeout'
            : 'request_error';
        const failed = {
          answer: null,
          latency: performance.now() - start,
          cost: null,
          failure,
          retryFailures,
        };
        if (http && stopsRun(http.status) && !stop.signal.aborted) {
          stop.abort();
          http.failures = countFailures([...results.filter(Boolean), failed]);
          throw http;
        }
        if (http && probe && unavailable(http.status)) {
          console.warn(`OpenRouter HTTP ${http.status}${http.detail ? ` — ${http.detail}` : ''}`);
          return { ...failed, unavailableStatus: http.status };
        }
        const wait = waits[retryFailures.length];
        if (
          !http ||
          (http.status !== 429 && (http.status < 500 || http.status > 599)) ||
          wait === undefined ||
          performance.now() + wait >= end ||
          deadline.aborted
        )
          return failed;
        try {
          await delay(wait, undefined, { signal: deadline });
        } catch {
          return failed;
        }
        retryFailures.push(failure);
      }
    }
    return { answer: null, latency: null, cost: null, failure: 'timeout' as const, retryFailures };
  }

  if (!items.length) return results;
  results[0] = await runItem(0, true);
  if (results[0].unavailableStatus) return results;
  let next = 1;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (!stop.signal.aborted && next < items.length) {
        const index = next++;
        results[index] = await runItem(index, false);
      }
    }),
  );
  return results;
}

export async function postOpenRouter(
  endpoint: 'decisions' | 'chat/completions',
  key: string,
  signal: AbortSignal,
  body: Record<string, unknown>,
  probe = false,
) {
  const response = await fetch(`https://openrouter.ai/api/v1/${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    signal,
    redirect: 'error',
    body: JSON.stringify({ ...body, provider: { zdr: true, data_collection: 'deny' } }),
  });
  if (!response.ok) {
    let detail: string | undefined;
    if (probe && unavailable(response.status)) {
      const body = (await response.json().catch(() => null)) as {
        error?: { message?: unknown };
      } | null;
      const message = body?.error?.message;
      if (typeof message === 'string') {
        detail = message
          .replace(/sk-[\w.-]+/gi, '[redacted]')
          .replace(/\p{Cc}/gu, ' ')
          .trim()
          .slice(0, 200)
          .trimEnd();
      }
    } else {
      void response.body?.cancel().catch(() => {});
    }
    throw new HttpFailure(response.status, detail);
  }
  return (await response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  })) as {
    answers?: Record<string, { choice?: unknown; confidence?: unknown; value?: unknown }>;
    choices?: { message?: { content?: string } }[];
    usage?: { cost?: number };
  } | null;
}

export function reportedCost(response: Awaited<ReturnType<typeof postOpenRouter>>) {
  const cost = response?.usage?.cost;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null;
}

export function trialStats(trials: Trial<unknown>[]) {
  const latencies = trials
    .flatMap(({ latency, failure }) => (latency === null || failure ? [] : [latency]))
    .sort((a, b) => a - b);
  const percentile = (p: number) => Math.round(latencies[Math.ceil(latencies.length * p) - 1] ?? 0);
  const costs = trials.flatMap(({ cost }) => (cost === null ? [] : [cost]));
  const failures = countFailures(trials);
  const retries = trials.reduce((sum, trial) => sum + (trial.retryFailures?.length ?? 0), 0);
  const attempted = trials.filter(({ latency }) => latency !== null);
  const cost = costs.reduce((sum, amount) => sum + amount, 0);
  return {
    p50Ms: latencies.length ? percentile(0.5) : null,
    p95Ms: latencies.length ? percentile(0.95) : null,
    reportedCostUsd: costs.length ? cost : null,
    costPer1000CallsUsd: costs.length ? (cost * 1000) / costs.length : null,
    costReported: costs.length,
    requests: attempted.length + retries,
    retries,
    failedCalls: attempted.filter(({ failure }) => failure !== null).length + retries,
    slowerThan5s: latencies.filter((ms) => ms > 5_000).length,
    failures,
  };
}
