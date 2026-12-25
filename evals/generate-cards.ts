import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import cards from './cards/expected.json';

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const folder = process.argv[2];
if (!folder) {
  console.error('Use generate-cards.ts <output-folder>.');
  process.exitCode = 1;
} else {
  mkdirSync(folder, { recursive: true });
  for (const [index, [id, card]] of Object.entries(cards).entries()) {
    const badge = id === 'card-19';
    const lines = [card.name_latin, card.title, card.company, card.email, card.phone, card.website];
    if (id === 'card-20') lines.push('Assistant: Kelvori Trel');
    const palette = [
      { paper: '#f6ecd9', ink: '#342419' },
      { paper: '#192c3b', ink: '#f9f3de' },
      { paper: '#e1eee5', ink: '#153c2e' },
    ][index % 3]!;
    const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Fictional card ${index + 1}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #777; padding: 30px; }
  main { display: grid; align-content: center; gap: 7px; width: ${badge ? 360 : 630}px;
    height: ${badge ? 510 : 360}px; padding: 38px; font: 23px system-ui, sans-serif;
    color: ${palette.ink}; background: ${palette.paper}; border: 3px solid currentColor; }
  h1 { font-size: 43px; margin: 0 0 8px; }
  p { margin: 0; }
  .slot { justify-self: center; width: 80px; height: 13px; border: 2px solid; border-radius: 10px; margin-bottom: 45px; }
</style>
<main>
  ${badge ? '<div class="slot"></div>' : ''}
  <h1 dir="auto">${escapeHtml(card.name)}</h1>
  ${lines
    .filter((line) => line !== null)
    .map((line) => `<p dir="auto">${escapeHtml(line)}</p>`)
    .join('\n  ')}
</main></html>
`;
    writeFileSync(join(folder, `${id}.html`), html, { flag: 'wx' });
  }
}
