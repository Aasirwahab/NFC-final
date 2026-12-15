/**
 * Build gate — spec Phase 0: "deliberately removing one environment variable fails
 * the build rather than the request."
 *
 * Runs as `prebuild`. Loads the same .env files Next.js would, then validates both
 * halves of the environment against the one Zod schema in lib/env.schema.ts.
 */
import { config as loadEnv } from 'dotenv';
import {
  clientEnvSchema,
  formatEnvIssues,
  productionModelIssues,
  serverEnvSchema,
} from '../lib/env.schema';

// Next.js load order: .env, .env.[mode], .env.local, .env.[mode].local (last wins).
// dotenv does not overwrite already-set keys, so load highest priority first.
const mode = process.env.NODE_ENV ?? 'development';
for (const file of [`.env.${mode}.local`, '.env.local', `.env.${mode}`, '.env']) {
  loadEnv({ path: file, quiet: true });
}

const results = [
  { label: 'server', result: serverEnvSchema.safeParse(process.env) },
  { label: 'public', result: clientEnvSchema.safeParse(process.env) },
];

const failures = results.filter((r) => !r.result.success);

if (failures.length > 0) {
  console.error('\nEnvironment check failed.\n');
  for (const { label, result } of failures) {
    if (!result.success) {
      console.error(`${label} environment:\n${formatEnvIssues(result.error)}\n`);
    }
  }
  console.error('Copy .env.example to .env.local and fill in the missing values.\n');
  process.exit(1);
}

// A production build on a mock model, or without OpenRouter's zero-retention routing, is
// refused here, before it can deploy. Only here: at runtime /api/health reports it instead.
const modelIssues = productionModelIssues(process.env);
if (modelIssues.length > 0) {
  console.error(
    `\nProduction model check failed (VERCEL_ENV=production):\n  ${modelIssues.join('\n  ')}\n` +
      'Set MODEL_PROVIDER=openrouter, MODEL_API_KEY and real model ids, or disconnect this\n' +
      'Vercel project from Git (docs/RELEASE-v0.3.0.md, section 2).\n',
  );
  process.exit(1);
}

// A short webhook secret is easy to brute-force. Warn only: a hard stop could block a
// deploy of a live app whose secret we cannot see from here.
const calSecret = process.env.CAL_WEBHOOK_SECRET?.trim();
if (calSecret && calSecret.length < 24) {
  console.warn(
    '\n!! WARNING: CAL_WEBHOOK_SECRET is shorter than 24 characters. Use a long random value.\n',
  );
}

console.log('Environment check passed.');
