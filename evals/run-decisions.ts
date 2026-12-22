import { strict as assert } from 'node:assert';
import { pathToFileURL } from 'node:url';
import cases from './decisions/cases.json';
import {
  modelKey,
  postOpenRouter,
  reportedCost,
  reportEvalError,
  requireModels,
  runTrials,
  saveOnStop,
  trialStats,
  type Trial,
} from './openrouter';
import { evalArgs, finishReport, writeReport } from './report';

type Answer = { answer: string; confidence: number };
type Decision = { expected: string; answer: Answer | null };

export function scoreDecisions(rows: Decision[]) {
  let correct = 0;
  let wrongConfident = 0;
  let squaredError = 0;
  let valid = 0;
  for (const { expected, answer } of rows) {
    if (!answer) continue;
    valid++;
    const hit = answer.answer === expected;
    if (hit) correct++;
    else if (answer.confidence >= 0.75) wrongConfident++;
    squaredError += (answer.confidence - Number(hit)) ** 2;
  }
  return {
    accuracy: correct / rows.length,
    wrongConfident,
    // Binary Brier score for whether the chosen answer is correct, over valid picks.
    brier: valid ? squaredError / valid : null,
    valid: valid / rows.length,
  };
}

function report(rows: Decision[]) {
  const { valid, ...scores } = scoreDecisions(rows);
  return { ...scores, validPercent: 100 * valid };
}

type DecisionRow = Trial<Answer> & { expected: string; category: string };

function modelReport(model: string, rows: DecisionRow[]) {
  const categories = Object.fromEntries(
    [...new Set(rows.map(({ category }) => category))].map((category) => {
      const group = rows.filter((row) => row.category === category);
      return [category, { ...report(group), ...trialStats(group) }];
    }),
  );
  return {
    model,
    status: rows[0]?.unavailableStatus ? 'unavailable' : 'available',
    httpStatus: rows[0]?.unavailableStatus,
    ...report(rows),
    ...trialStats(rows),
    categories,
  };
}

function selftest() {
  const canned = { expected: 'a', category: 'website', latency: 10, cost: 0.001 };
  const results = [
    modelReport('fictional/incorrect', [
      { ...canned, answer: { answer: 'b', confidence: 0.75 }, failure: null },
      { ...canned, latency: 6000, answer: null, failure: 'invalid_answer' },
    ]),
    modelReport('fictional/complete', [
      {
        ...canned,
        answer: { answer: 'a', confidence: 1 },
        failure: null,
        retryFailures: ['http_429'],
      },
      { ...canned, answer: { answer: 'b', confidence: 0.8 }, failure: null },
    ]),
    modelReport('fictional/partial', [
      { ...canned, answer: { answer: 'a', confidence: 1 }, failure: null },
      { ...canned, latency: 6000, answer: null, failure: 'invalid_answer' },
    ]),
    modelReport('fictional/unavailable', [
      { ...canned, cost: null, answer: null, failure: 'http_400', unavailableStatus: 400 },
    ]),
    modelReport('fictional/correct', [
      { ...canned, answer: { answer: 'a', confidence: 1 }, failure: null },
    ]),
  ];
  assert.equal(results[0]!.brier, 0.5625);
  assert.equal(results[0]!.slowerThan5s, 0);
  assert.equal(results[0]!.p95Ms, 10);
  assert.equal(results[1]!.retries, 1);
  assert.equal(results[2]!.accuracy, 0.5);
  return results;
}

async function runDecisions(models: string[], out: string | undefined) {
  requireModels(models);
  const key = await modelKey();
  const results = [];
  for (const model of models) {
    const trials = await saveOnStop(
      out,
      results,
      runTrials(
        cases,
        { callTimeoutMs: 2_500, totalTimeoutMs: 90_000 },
        async (item, signal, probe) => {
          const response = await postOpenRouter(
            'decisions',
            key,
            signal,
            {
              model,
              state: item.state,
              questions: {
                answer: {
                  type: 'choice',
                  instructions: item.question,
                  criteria: Object.fromEntries(item.options.map((option) => [option, option])),
                },
              },
            },
            probe,
          );
          const pick = response?.answers?.answer;
          const choice = pick?.choice;
          const confidence = pick?.confidence;
          const answer =
            typeof choice === 'string' &&
            item.options.includes(choice) &&
            typeof confidence === 'number' &&
            confidence >= 0 &&
            confidence <= 1
              ? { answer: choice, confidence }
              : null;
          return { answer, cost: reportedCost(response) };
        },
      ),
    );
    const rows = trials.map((trial, index) => ({
      ...trial,
      category: cases[index]!.category,
      expected: cases[index]!.expected,
    }));
    const result = modelReport(model, rows);
    results.push(result);
    await writeReport(out, results);
    console.log(JSON.stringify(result));
  }
  return results;
}

export async function main(args: string[]) {
  const { positionals, out } = evalArgs(args);
  const results =
    positionals.length === 1 && positionals[0] === '--selftest'
      ? selftest()
      : await runDecisions(positionals, out);
  results.sort(
    (a, b) =>
      Number(a.status === 'unavailable') - Number(b.status === 'unavailable') ||
      b.accuracy - a.accuracy ||
      b.validPercent - a.validPercent ||
      a.wrongConfident - b.wrongConfident ||
      (a.brier ?? Infinity) - (b.brier ?? Infinity) ||
      (a.p95Ms ?? Infinity) - (b.p95Ms ?? Infinity),
  );
  await finishReport(
    out,
    results,
    [
      'Model',
      'Status',
      'accuracy',
      'valid%',
      'wrongConfident',
      'brier',
      'p95 ms',
      'Failed calls',
      'USD/1k calls',
      'costReported/requests',
    ],
    results.map((r) => [
      r.model,
      r.httpStatus ? `unavailable (${r.httpStatus})` : r.status,
      r.accuracy,
      r.validPercent,
      r.wrongConfident,
      r.brier,
      r.p95Ms,
      r.failedCalls,
      r.costPer1000CallsUsd,
      `${r.costReported}/${r.requests}`,
    ]),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error: unknown) =>
    reportEvalError(
      error,
      'Decision eval failed. Use run-decisions.ts <provider/model> [...] [--out results.json] or --selftest.',
    ),
  );
}
