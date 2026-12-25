import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';

export class EvalInputError extends Error {}

export function evalArgs(args: string[]) {
  const positionals: string[] = [];
  let out: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg !== '--out') {
      positionals.push(arg);
      continue;
    }
    const file = args[++i];
    if (out || !file || file.startsWith('--') || !file.endsWith('.json')) {
      throw new EvalInputError('Use --out once, followed by a .json filename.');
    }
    out = file;
  }
  return { positionals, out };
}

export async function writeReport(out: string | undefined, results: object[]) {
  if (!out) return;
  const tmp = `${out}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(results, null, 2) + '\n');
    await rename(tmp, out);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    throw new EvalInputError('Could not write the aggregate JSON report.');
  }
}

export async function finishReport(
  out: string | undefined,
  results: object[],
  headers: string[],
  rows: (string | number | null)[][],
) {
  await writeReport(out, results);
  const table = [headers, ...rows].map((row) =>
    row.map((value) =>
      value === null
        ? 'n/a'
        : typeof value === 'number'
          ? Number(value.toPrecision(5)).toString()
          : value,
    ),
  );
  const widths = headers.map((_, i) => Math.max(...table.map((row) => row[i]!.length)));
  console.log(
    table
      .map((row) =>
        row
          .map((cell, i) => cell.padEnd(widths[i]!))
          .join('  ')
          .trimEnd(),
      )
      .join('\n'),
  );
}
