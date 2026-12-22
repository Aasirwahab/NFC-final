import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
const disabled = process.env.NEXT_PUBLIC_CAPTURE_SHELL === '0';
const dir = '/dashboard/capture-static/';
const outdir = 'public' + dir;
const files = {};
const digest = (bytes) => createHash('sha256').update(bytes).digest('base64');
async function asset(file, bytes) {
  files[dir + file] = 'sha256-' + digest(bytes);
  await writeFile(outdir + file, bytes);
  return dir + file;
}
let page = '';
if (!disabled) {
  await mkdir(outdir, { recursive: true });
  const output = await build({
    entryPoints: ['app/(app)/sessions/[id]/edit/cold-entry.tsx'],
    entryNames: 'capture-[hash]',
    outdir,
    write: false,
    bundle: true,
    minify: true,
    target: 'safari16',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const paths = {};
  for (const file of output.outputFiles) {
    paths[file.path.split('.').pop()] = await asset(basename(file.path), file.contents);
  }
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Capture</title><link rel="stylesheet" href="${paths.css}" integrity="${files[paths.css]}"><script defer src="${paths.js}" integrity="${files[paths.js]}"></script></head><body><main id="capture"></main></body></html>`;
  page = await asset('capture-offline.html', html);
}
const name = 'insignar-capture-' + digest(JSON.stringify(files));
const worker = await readFile('lib/http/capture-worker.js', 'utf8');
await writeFile(
  'public/capture-sw.js',
  `const CAPTURE_BUILD=${JSON.stringify({ files, name, page, disabled })};\n${worker}`,
);
