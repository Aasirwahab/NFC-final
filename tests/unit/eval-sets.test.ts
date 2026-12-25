import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import cases from '../../evals/decisions/cases.json';
import cards from '../../evals/cards/expected.json';
import { scoreDecisions } from '../../evals/run-decisions';
import { scoreScans } from '../../evals/run-scans';

it('keeps evaluation modules out of app and lib imports', () => {
  for (const root of ['app', 'lib']) {
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
      const path = resolve(root, file);
      const source = ts.preProcessFile(readFileSync(path, 'utf8'), true, true);
      for (const entry of [...source.importedFiles, ...source.referencedFiles]) {
        const target = entry.fileName.startsWith('@/')
          ? resolve(entry.fileName.slice(2))
          : resolve(dirname(path), entry.fileName);
        expect(relative(process.cwd(), target), path).not.toMatch(/^evals(?:[/\\]|$)/);
      }
    }
  }
});

it('ships diverse fictional decisions and screenshot expectations', () => {
  expect(cases.length).toBeGreaterThanOrEqual(60);
  expect(new Set(cases.map((item) => item.category))).toEqual(
    new Set(['website', 'employer', 'topics', 'claim']),
  );
  expect(cases.every((item) => item.options.includes(item.expected))).toBe(true);
  expect(Object.keys(cards).length).toBeGreaterThanOrEqual(20);
});

it('uses correctness and confidence to score picks, including invalid responses', () => {
  expect(
    scoreDecisions([
      { expected: 'A', answer: { answer: 'A', confidence: 1 } },
      { expected: 'B', answer: { answer: 'A', confidence: 0.75 } },
      { expected: 'B', answer: null },
    ]),
  ).toEqual({ accuracy: 1 / 3, wrongConfident: 1, brier: 0.28125, valid: 2 / 3 });
});

it('distinguishes invented scan fields from incorrectly copied fields', () => {
  const expected = {
    name: 'Vexa Fintrel',
    name_latin: null,
    title: null,
    company: null,
    email: null,
    phone: null,
    website: null,
  };
  const answer = { ...expected, name: 'Vexa', company: 'Fictional Co' };
  expect(scoreScans([{ expected, answer }])).toMatchObject({
    exact: { name: 0, title: 1, company: 0 },
    invented: { name: 0, title: 0, company: 1 },
    valid: 1,
  });
});

it('counts HTTP failures, invalid answers, and calls over five seconds', async () => {
  const { postOpenRouter, runTrials, trialStats } = await import('../../evals/openrouter');
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response('private body', { status: 418 }))
    .mockResolvedValueOnce(new Response('private body', { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  try {
    const rows = await runTrials(
      [1, 2],
      { callTimeoutMs: 100, totalTimeoutMs: 200 },
      async (_item, signal) => {
        await postOpenRouter('decisions', 'fictional-key', signal, {});
        return { answer: null, cost: null };
      },
    );
    const slow = { answer: 'ok', latency: 5001, cost: null, failure: null };
    expect(trialStats([...rows, slow])).toMatchObject({
      slowerThan5s: 1,
      failures: { http_418: 1, invalid_answer: 1 },
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  [401, 'key rejected'],
  [402, 'no credit'],
])('stops further calls immediately on HTTP %i', async (status, reason) => {
  const { postOpenRouter, runTrials } = await import('../../evals/openrouter');
  const fetch = vi.fn(async () => new Response('private body', { status }));
  vi.stubGlobal('fetch', fetch);
  try {
    await expect(
      runTrials(
        Array.from({ length: 20 }),
        { callTimeoutMs: 100, totalTimeoutMs: 200 },
        async (_item, signal) => {
          await postOpenRouter('decisions', 'fictional-key', signal, {});
          return { answer: null, cost: null };
        },
      ),
    ).rejects.toThrow(reason);
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  { callTimeoutMs: 5, totalTimeoutMs: 100 },
  { callTimeoutMs: 100, totalTimeoutMs: 5 },
])('counts expiry under either time limit', async (options) => {
  const { runTrials, trialStats } = await import('../../evals/openrouter');
  const rows = await runTrials([1], options, async (_item, signal) => {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 40);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(signal.reason);
        },
        { once: true },
      );
    });
    return { answer: 'ok', cost: null };
  });
  expect(trialStats(rows).failures).toEqual({ timeout: 1 });
});

it('compares contacts using NFC, whitespace, casing and phone digits while preserving the leading plus', () => {
  const expected = {
    ...cards['card-01'],
    name: 'Véxa Fintrel',
    phone: '+1 202-555-0143',
    website: 'vexa.example',
  };
  const answer = {
    ...expected,
    name: ' Ve\u0301xa  Fintrel ',
    phone: '+1 (202) 555-0143',
    email: expected.email!.toUpperCase(),
    website: 'https://www.VEXA.EXAMPLE/',
  };
  expect(scoreScans([{ expected, answer }], false)).toMatchObject({
    contactExact: 1,
    exact: { name: 1, phone: 1, email: 1, website: 1, name_latin: 'not supported' },
  });
  expect(scoreScans([{ expected, answer: { ...answer, phone: '12025550143' } }])).toMatchObject({
    contactExact: 0,
  });
});

it('runs both scan protocols on clean and hard images and saves aggregate scores', async () => {
  const { main } = await import('../../evals/run-scans');
  const folder = mkdtempSync(join(tmpdir(), 'fictional-eval-'));
  const expected = cards['card-01'];
  const data = Buffer.from('fictional image bytes');
  const output = join(folder, 'results.json');
  writeFileSync(join(folder, 'expected.json'), JSON.stringify({ 'card-01': expected }));
  writeFileSync(join(folder, 'card-01-hard.png'), data);
  const fetch = vi.fn(async (url: string, request: RequestInit) => {
    const payload = JSON.parse(request.body as string);
    if (url.endsWith('/decisions')) {
      expect(payload.state).toBeUndefined();
      expect(payload.provider).toEqual({ zdr: true, data_collection: 'deny' });
      expect(payload.assets.card).toEqual({
        type: 'image',
        format: payload.assets.card.format,
        data_base64: data.toString('base64'),
      });
      expect(Object.keys(payload.questions)).toEqual([
        'name',
        'title',
        'company',
        'email',
        'phone',
        'website',
      ]);
      expect(payload.questions.email).toMatchObject({ type: 'extract_text' });
      const answers = Object.fromEntries(
        Object.keys(payload.questions).map((field) => [
          field,
          { value: expected[field as keyof typeof expected], confidence: 0.9 },
        ]),
      );
      return Response.json({ answers, usage: { cost: 0.002 } });
    }
    expect(payload.reasoning).toEqual({ effort: 'minimal' });
    expect(payload.messages[1].content[1].image_url.url).toMatch(/^data:image\/(jpeg|png);base64,/);
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ ...expected, name: null }) } }],
    });
  });
  vi.stubEnv('MODEL_API_KEY', 'fictional-key');
  vi.stubGlobal('fetch', fetch);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const args = [
      folder,
      join(folder, 'expected.json'),
      'fictional/chat@minimal',
      'extract:fictional/extraction',
      '--out',
      output,
    ];
    await expect(main(args)).rejects.toThrow('card-01');
    expect(fetch).not.toHaveBeenCalled();
    writeFileSync(join(folder, 'card-01.jpg'), data);
    await main(args);
    expect(fetch.mock.calls.map(([url]) => url.split('/').at(-1))).toEqual([
      'completions',
      'completions',
      'decisions',
      'decisions',
    ]);
    const formats = fetch.mock.calls
      .slice(2)
      .map(([, req]) => JSON.parse(req.body as string).assets.card.format);
    expect(formats.sort()).toEqual(['jpeg', 'png']);
    const saved = readFileSync(output, 'utf8');
    expect(saved).not.toContain('fictional-key');
    expect(saved).not.toContain(expected.name!);
    const results = JSON.parse(saved);
    expect(results[0]).toMatchObject({
      model: 'extract:fictional/extraction',
      contactExact: 1,
      costPer1000CardsUsd: 2,
      exact: { name_latin: 'not supported' },
      clean: { contactExact: 1 },
      hard: { contactExact: 1 },
    });
    expect(results[1]).toMatchObject({ model: 'fictional/chat@minimal', validPercent: 100 });
    expect(log.mock.calls.at(-1)?.[0]).toMatch(/Model[^\n]+contactExact/);
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(folder, { recursive: true, force: true });
  }
});

it('writes sorted aggregate results and prints a table for the decisions self-test', async () => {
  const { main } = await import('../../evals/run-decisions');
  const folder = mkdtempSync(join(tmpdir(), 'fictional-eval-'));
  const output = join(folder, 'results.json');
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await main(['--selftest', '--out', output]);
    const results = JSON.parse(readFileSync(output, 'utf8'));
    expect(results[0]).toMatchObject({
      accuracy: 1,
      wrongConfident: 0,
      brier: 0,
      p95Ms: expect.any(Number),
    });
    expect(log.mock.calls.at(-1)?.[0]).toMatch(
      /Model[^\n]+accuracy[^\n]+wrongConfident[^\n]+brier/,
    );
  } finally {
    log.mockRestore();
    rmSync(folder, { recursive: true, force: true });
  }
});

it('scores fields after production cleaning and excludes invented transliterations from ranking', () => {
  const expected = {
    ...cards['card-01'],
    name: '伏凛禾',
    name_latin: null,
    title: 'Design Lead',
    website: 'http://vexa.example///',
  };
  const answer = {
    ...expected,
    name_latin: 'Fu Linhe',
    title: ' Design  Lead ',
    email: '  HELLO@VEXLUNE-CARD-01.EXAMPLE ',
    website: 'https://www.vexa.example/',
    phone: 'invalid',
  };
  expect(scoreScans([{ expected, answer }])).toMatchObject({
    contactExact: 1,
    exact: { title: 1, website: 1 },
    invented: { name_latin: 1, phone: 0 },
    inventedTotal: 0,
  });
});

it('skips a model after an unsupported probe and keeps a redacted diagnostic', async () => {
  const { postOpenRouter, runTrials } = await import('../../evals/openrouter');
  const fetch = vi.fn(async () =>
    Response.json(
      {
        error: { message: '  Unsupported model sk-fictional-secret  ' },
      },
      { status: 422 },
    ),
  );
  vi.stubGlobal('fetch', fetch);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const rows = await runTrials(
      [1, 2, 3],
      { callTimeoutMs: 100, totalTimeoutMs: 500 },
      async (_item, signal, probe) => {
        await postOpenRouter('decisions', 'fictional-key', signal, {}, probe);
        return { answer: 'ok', cost: null };
      },
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(rows[0]).toMatchObject({ unavailableStatus: 422 });
    expect(warn.mock.calls.flat().join(' ')).toContain('Unsupported model [redacted]');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('sk-fictional-secret');
  } finally {
    warn.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('retries the same item on 429 and 503 and times only the successful attempt', async () => {
  const { postOpenRouter, runTrials, trialStats } = await import('../../evals/openrouter');
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ usage: { cost: 0.002 } }));
  vi.stubGlobal('fetch', fetch);
  try {
    const rows = await runTrials(
      [1],
      { callTimeoutMs: 500, totalTimeoutMs: 6500 },
      async (item, signal) => {
        await postOpenRouter('decisions', 'fictional-key', signal, { item });
        return { answer: 'ok', cost: 0.002 };
      },
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(new Set(fetch.mock.calls.map(([, req]) => req.body)).size).toBe(1);
    expect(trialStats(rows)).toMatchObject({
      retries: 2,
      failedCalls: 2,
      requests: 3,
      costPer1000CallsUsd: 2,
    });
    expect(trialStats(rows).p95Ms).toBeLessThan(500);
  } finally {
    vi.unstubAllGlobals();
  }
}, 8_000);

it('checkpoints earlier paid models before a later model stops on 402', async () => {
  const { main } = await import('../../evals/run-decisions');
  const folder = mkdtempSync(join(tmpdir(), 'fictional-eval-'));
  const output = join(folder, 'results.json');
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    if (JSON.parse(init.body as string).model === 'fictional/no-credit') {
      expect(JSON.parse(readFileSync(output, 'utf8'))[0].model).toBe('fictional/first');
      return new Response(null, { status: 402 });
    }
    return Response.json({
      answers: { answer: { choice: 'none', confidence: 1 } },
      usage: { cost: 0.001 },
    });
  });
  vi.stubEnv('MODEL_API_KEY', 'fictional-key');
  vi.stubGlobal('fetch', fetch);
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    await expect(main(['fictional/first', 'fictional/no-credit', '--out', output])).rejects.toThrow(
      'no credit',
    );
    expect(JSON.parse(readFileSync(output, 'utf8'))).toMatchObject([
      { model: 'fictional/first', costPer1000CallsUsd: expect.any(Number) },
    ]);
    expect(fetch).toHaveBeenCalledTimes(cases.length + 1);
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(folder, { recursive: true, force: true });
  }
});
