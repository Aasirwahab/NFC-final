#!/usr/bin/env node
/**
 * Prospect page speed budget (postbuild).
 *
 * /c/[code] is the page a prospect opens on their phone right after a tap; it must
 * be readable in under two seconds on mobile data (spec §8). This sums the gzipped
 * JavaScript the browser loads for it (framework + page chunks, not the legacy
 * polyfills modern phones skip) and fails the build above the budget.
 *
 * 2026-11-15 baseline: 172 KB after keeping zod out of the browser (it was ~261 KB).
 * Raise the budget only on purpose, in review, with the reason in the commit.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const BUDGET_KB = 190;
const NEXT = join(process.cwd(), '.next');
const ROUTE = '/c/[code]/page';

globalThis.self = globalThis;
await import(
  pathToFileURL(join(NEXT, 'server/app/c/[code]/page_client-reference-manifest.js')).href
);
const manifest = globalThis.__RSC_MANIFEST?.[ROUTE];
// Webpack lists the chunk group on each client reference instead of entryJSFiles.
// Its manifest also contains references from unrelated layouts. Count only groups
// for this page, its boundaries and the root layout, including their shared chunks.
function webpackEntries(modules) {
  const groups = Object.values(modules ?? {}).map(({ chunks }) =>
    (chunks ?? [])
      .filter((file) => typeof file === 'string' && file.endsWith('.js'))
      .map(decodeURIComponent),
  );
  const prefix = 'static/chunks/app/c/[code]/';
  if (!groups.some((files) => files.some((file) => file.startsWith(prefix + 'page-')))) return null;
  return groups
    .filter((files) =>
      files.some((file) => file.startsWith('static/chunks/app/layout-') || file.startsWith(prefix)),
    )
    .flat();
}

const entries = manifest?.entryJSFiles
  ? Object.values(manifest.entryJSFiles).flat()
  : webpackEntries(manifest?.clientModules);
if (!entries?.length) {
  console.error(`prospect budget: no client manifest for ${ROUTE}; build layout changed?`);
  process.exit(1);
}
const build = JSON.parse(readFileSync(join(NEXT, 'build-manifest.json'), 'utf8'));
const files = new Set([...(build.rootMainFiles ?? []), ...entries]);

let total = 0;
const sizes = [];
for (const file of files) {
  const gz = gzipSync(readFileSync(join(NEXT, file.replace(/^\/?_next\//, '')))).length;
  total += gz;
  sizes.push([gz, file]);
}
const kb = (n) => Math.round(n / 1024);
console.log(
  `prospect page JS: ${kb(total)} KB gzipped (budget ${BUDGET_KB} KB, ${files.size} files)`,
);
if (total > BUDGET_KB * 1024) {
  sizes.sort((a, b) => b[0] - a[0]);
  for (const [gz, file] of sizes.slice(0, 5)) console.error(`  ${kb(gz)} KB  ${file}`);
  console.error(
    'prospect budget exceeded: keep heavy libraries (zod, AI SDK, editors) off /c/[code].',
  );
  process.exit(1);
}
