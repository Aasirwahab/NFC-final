import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const script = join(process.cwd(), 'scripts', 'check-client-bundle.mjs');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs the gate against a fake build whose only client chunk holds `contents`. */
function gate(contents: string, env: Record<string, string> = {}, asset?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-'));
  dirs.push(dir);
  mkdirSync(join(dir, '.next', 'static'), { recursive: true });
  writeFileSync(join(dir, '.next', 'static', 'chunk.js'), asset ? 'const safe = true;' : contents);
  if (asset) {
    mkdirSync(dirname(join(dir, asset)), { recursive: true });
    writeFileSync(join(dir, asset), contents);
  }
  return spawnSync(process.execPath, [script], {
    cwd: dir,
    env: { NODE_ENV: 'production', PATH: process.env.PATH, WORKER_SECRET: 'w'.repeat(32), ...env },
    encoding: 'utf8',
  });
}

it.each([
  'public/capture-sw.js',
  'public/dashboard/capture-static/capture-offline.html',
  'public/dashboard/capture-static/capture-ABCDEFGH.js',
  'public/dashboard/capture-static/capture-ABCDEFGH.css',
])('checks names and inlined values in %s', (path) => {
  const secret = 'fictional-mail-secret-for-test';
  const leaked = gate(
    'AUTOPILOT_SECRET_KEY ' + secret,
    { GOOGLE_MAIL_CLIENT_SECRET: secret },
    path,
  );
  expect(leaked.status).toBe(1);
  expect(leaked.stderr).toContain('AUTOPILOT_SECRET_KEY');
  expect(leaked.stderr).toContain('VALUE of GOOGLE_MAIL_CLIENT_SECRET');
  expect(leaked.stderr).not.toContain(secret);
});

it('fails a client bundle that names NEXT_PUBLIC_SUPABASE_SECRET_KEY', () => {
  const leaked = gate('const k = process.env.NEXT_PUBLIC_SUPABASE_SECRET_KEY;');
  expect(leaked.status).toBe(1);
  expect(leaked.stderr).toContain('"NEXT_PUBLIC_SUPABASE_SECRET_KEY"');
  expect(gate('const ok = 1;').status).toBe(0);
});

it('fails a client bundle holding the secret key value Next.js inlined for that name', () => {
  // Next.js replaces process.env.NEXT_PUBLIC_* with the value at build time.
  const value = 'sb_secret_' + 'x'.repeat(30);
  const leaked = gate(`const k = "${value}";`, { NEXT_PUBLIC_SUPABASE_SECRET_KEY: value });
  expect(leaked.status).toBe(1);
  expect(leaked.stderr).toContain('VALUE of NEXT_PUBLIC_SUPABASE_SECRET_KEY');
});
