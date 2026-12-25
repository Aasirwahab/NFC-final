import { strict as assert } from 'node:assert';
import { readFile, readdir } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { CARD_INSTRUCTIONS } from '../lib/capture/card';
import { asciiDigits, cleanCard, outputSchema, type CardFields } from '../lib/capture/card-fields';
import cannedCards from './cards/expected.json';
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
import { EvalInputError, evalArgs, finishReport, writeReport } from './report';

type Scan = { expected: CardFields; answer: CardFields | null };
type ScanRow = Scan & Trial<CardFields> & { hard: boolean };
const fields = Object.keys(outputSchema.shape) as (keyof CardFields)[];
const extractionFields = fields.filter((field) => field !== 'name_latin');
const contacts = ['name', 'email', 'phone'] as const;
const formats: Record<string, string> = {
  '.jpeg': 'jpeg',
  '.jpg': 'jpeg',
  '.png': 'png',
  '.webp': 'webp',
};

function normalize(field: keyof CardFields, value: string | null) {
  if (value === null) return null;
  if (field === 'name' || field === 'name_latin')
    return value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (field === 'phone')
    return (value.trimStart().startsWith('+') ? '+' : '') + asciiDigits(value).replace(/\D/g, '');
  if (field === 'email' || field === 'title' || field === 'company') {
    const text = value.trim().replace(/\s+/gu, ' ');
    return field === 'email' ? text.toLowerCase() : text;
  }
  if (field === 'website')
    return value
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .replace(/\/+$/, '');
  return value;
}

export function scoreScans(input: Scan[], supportsLatin = true) {
  const rows = input.map(({ expected, answer }) => ({
    expected: cleanCard(expected),
    answer: answer && cleanCard(answer),
  }));
  const matches = ({ expected, answer }: Scan, field: keyof CardFields) =>
    answer !== null && normalize(field, answer[field]) === normalize(field, expected[field]);
  const exact = Object.fromEntries(
    fields.map((field) => [
      field,
      !supportsLatin && field === 'name_latin'
        ? 'not supported'
        : rows.filter((row) => matches(row, field)).length / rows.length,
    ]),
  );
  const invented = Object.fromEntries(
    fields.map((field) => [
      field,
      !supportsLatin && field === 'name_latin'
        ? 'not supported'
        : rows.filter(
            ({ expected, answer }) => answer && expected[field] === null && answer[field] !== null,
          ).length,
    ]),
  );
  return {
    contactExact:
      rows.filter((row) => contacts.every((field) => matches(row, field))).length / rows.length,
    exact,
    invented,
    inventedTotal: extractionFields.reduce((sum, field) => sum + Number(invented[field]), 0),
    valid: rows.filter(({ answer }) => answer !== null).length / rows.length,
  };
}

function report(rows: ScanRow[], supportsLatin: boolean) {
  const { valid, ...scores } = scoreScans(rows, supportsLatin);
  const stats = trialStats(rows);
  return {
    ...scores,
    validPercent: 100 * valid,
    ...stats,
    costPer1000CardsUsd: stats.costPer1000CallsUsd,
  };
}

function modelSpec(label: string) {
  const extraction = label.startsWith('extract:');
  const [model, effort = 'none', ...extra] = (
    extraction ? label.slice('extract:'.length) : label
  ).split('@');
  if (
    !model ||
    extra.length ||
    !['none', 'minimal', 'low'].includes(effort) ||
    (extraction && label.includes('@'))
  ) {
    throw new EvalInputError('Use provider/model[@none|@minimal|@low] or extract:provider/model.');
  }
  requireModels([model]);
  return { label, model, effort, extraction };
}

function scanRequest(spec: ReturnType<typeof modelSpec>, format: string, data: string) {
  if (spec.extraction) {
    const questions = Object.fromEntries(
      extractionFields.map((field) => [
        field,
        {
          type: 'extract_text',
          instructions: `Copy the printed ${field} exactly. Return null if absent.`,
        },
      ]),
    );
    return {
      model: spec.model,
      assets: { card: { type: 'image', format, data_base64: data } },
      questions,
    };
  }
  return {
    model: spec.model,
    reasoning: { effort: spec.effort },
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'card', strict: true, schema: z.toJSONSchema(outputSchema) },
    },
    messages: [
      { role: 'system', content: CARD_INSTRUCTIONS },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Read this business card.' },
          { type: 'image_url', image_url: { url: `data:image/${format};base64,${data}` } },
        ],
      },
    ],
  };
}

function parseAnswer(extraction: boolean, response: Awaited<ReturnType<typeof postOpenRouter>>) {
  if (extraction && !response?.answers) return null;
  try {
    const raw = extraction
      ? {
          name_latin: null,
          ...Object.fromEntries(
            extractionFields.map((field) => [field, response?.answers?.[field]?.value ?? null]),
          ),
        }
      : JSON.parse(response?.choices?.[0]?.message?.content ?? 'null');
    const parsed = outputSchema.safeParse(raw);
    return parsed.success ? cleanCard(parsed.data) : null;
  } catch {
    return null;
  }
}

function modelReport(model: string, rows: ScanRow[], extraction: boolean) {
  const clean = rows.filter((row) => !row.hard);
  const hard = rows.filter((row) => row.hard);
  return {
    model,
    status: rows[0]?.unavailableStatus ? 'unavailable' : 'available',
    httpStatus: rows[0]?.unavailableStatus,
    ...report(rows, !extraction),
    clean: clean.length ? report(clean, !extraction) : null,
    hard: hard.length ? report(hard, !extraction) : null,
  };
}

function scanFiles(names: string[], expected: Record<string, CardFields>) {
  const seen = new Set<string>();
  const files = names.flatMap((name) => {
    const { name: stem, ext } = parse(name);
    const format = formats[ext.toLowerCase()];
    if (!format) return [];
    const hard = stem.endsWith('-hard');
    const id = hard ? stem.slice(0, -'-hard'.length) : stem;
    if (!Object.hasOwn(expected, id) || seen.has(stem)) {
      throw new EvalInputError(`Unexpected or duplicate image: ${name}`);
    }
    seen.add(stem);
    return [{ name, format, hard, expected: expected[id]! }];
  });
  const missing = Object.keys(expected).filter((id) => !seen.has(id));
  if (missing.length) throw new EvalInputError(`Missing clean card image: ${missing.join(', ')}`);
  if (files.some(({ hard }) => hard)) {
    const missingHard = Object.keys(expected).filter((id) => !seen.has(`${id}-hard`));
    if (missingHard.length)
      throw new EvalInputError(`Missing hard card image: ${missingHard.join(', ')}`);
  }
  if (!files.length) throw new EvalInputError('No card images supplied.');

  return files;
}

function selftest() {
  const expected = cannedCards['card-01'];
  const fixture = { 'card-01': expected };
  assert.throws(
    () => scanFiles(['card-01-hard.png'], fixture),
    /Missing clean card image: card-01/,
  );
  assert.deepEqual(
    scanFiles(['card-01.jpg', 'card-01-hard.png'], fixture).map(({ hard }) => hard),
    [false, true],
  );
  assert.throws(
    () =>
      scanFiles(['card-01.jpg', 'card-01-hard.png', 'card-02.jpg'], {
        ...fixture,
        'card-02': cannedCards['card-02'],
      }),
    /Missing hard card image: card-02/,
  );
  const answers = Object.fromEntries(
    extractionFields
      .filter((field) => expected[field] !== null)
      .map((field) => [field, { value: expected[field] }]),
  );
  const outcome = { latency: 5100, cost: 0.002, failure: null };
  const extraction = modelSpec('extract:fictional/reader');
  const chat = modelSpec('fictional/chat@minimal');
  assert.deepEqual(scanRequest(extraction, 'jpeg', 'Y2FyZA==').assets?.card, {
    type: 'image',
    format: 'jpeg',
    data_base64: 'Y2FyZA==',
  });
  assert.equal(scanRequest(chat, 'png', 'Y2FyZA==').reasoning?.effort, 'minimal');
  const reports = [
    modelReport(
      extraction.label,
      [
        { ...outcome, hard: false, expected, answer: parseAnswer(true, { answers }) },
        { ...outcome, hard: true, expected, answer: parseAnswer(true, { answers }) },
      ],
      true,
    ),
    modelReport(
      chat.label,
      [
        {
          ...outcome,
          hard: false,
          expected,
          answer: parseAnswer(false, {
            choices: [{ message: { content: JSON.stringify(expected) } }],
          }),
        },
        {
          ...outcome,
          hard: true,
          expected,
          answer: parseAnswer(false, {
            choices: [{ message: { content: JSON.stringify({ ...expected, name: null }) } }],
          }),
        },
      ],
      false,
    ),
  ];
  assert.equal(reports[0]!.exact.name_latin, 'not supported');
  assert.equal(reports[0]!.contactExact, 1);
  assert.equal(reports[0]!.costPer1000CallsUsd, 2);
  assert.equal(reports[1]!.contactExact, 0.5);
  return reports;
}

async function runScans(args: string[], out: string | undefined) {
  const [folder, expectedFile, ...labels] = args;
  if (!folder || !expectedFile || !labels.length)
    throw new EvalInputError('Supply an image folder, expected JSON and one or more models.');
  const models = labels.map(modelSpec);
  const expected = z
    .record(z.string(), outputSchema)
    .parse(JSON.parse(await readFile(expectedFile, 'utf8')));
  const entries = await readdir(folder, { withFileTypes: true });
  const files = scanFiles(
    entries.filter((entry) => entry.isFile()).map((entry) => entry.name),
    expected,
  );

  const key = await modelKey();
  const results = [];
  for (const spec of models) {
    const trials = await saveOnStop(
      out,
      results,
      runTrials(
        files,
        { callTimeoutMs: 20_000, totalTimeoutMs: 240_000 },
        async (file, signal, probe) => {
          const data = (await readFile(join(folder, file.name), { signal })).toString('base64');
          const response = await postOpenRouter(
            spec.extraction ? 'decisions' : 'chat/completions',
            key,
            signal,
            scanRequest(spec, file.format, data),
            probe,
          );
          return { answer: parseAnswer(spec.extraction, response), cost: reportedCost(response) };
        },
      ),
    );
    const rows = trials.map((trial, i) => ({
      ...trial,
      expected: files[i]!.expected,
      hard: files[i]!.hard,
    }));
    const result = modelReport(spec.label, rows, spec.extraction);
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
      : await runScans(positionals, out);
  results.sort(
    (a, b) =>
      Number(a.status === 'unavailable') - Number(b.status === 'unavailable') ||
      b.contactExact - a.contactExact ||
      a.inventedTotal - b.inventedTotal ||
      (a.p95Ms ?? Infinity) - (b.p95Ms ?? Infinity),
  );
  await finishReport(
    out,
    results,
    [
      'Model',
      'Status',
      'contactExact',
      'Invented',
      'p95 ms',
      'Failed calls',
      'USD/1k calls',
      'costReported/requests',
    ],
    results.map((r) => [
      r.model,
      r.httpStatus ? `unavailable (${r.httpStatus})` : r.status,
      r.contactExact,
      r.inventedTotal,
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
      'Scan eval failed. Use run-scans.ts <image-folder> <expected.json> <models...> [--out results.json] or --selftest.',
    ),
  );
}
