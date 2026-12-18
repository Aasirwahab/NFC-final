import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Pulse, pulseBriefs } from '@/app/c/[code]/pulse';
it('offers three optional collapsed choices, without following links or submitting a form', () => {
  const html = renderToStaticMarkup(<Pulse topic="Parking" first="Sam" />);
  expect(html.match(/aria-pressed="false"/g)).toHaveLength(3);
  expect(html.match(/type="button"/g)).toHaveLength(3);
  expect(html).toContain('aria-live="polite"');
  expect(html).not.toContain('href=');
  expect(html).not.toContain('Parking');
});
it('makes each brief actionable around the supplied public topic', () => {
  for (const option of pulseBriefs('Weekend parking', 'Sam')) {
    expect(option.steps).toHaveLength(3);
    expect(option.steps.join(' ')).toContain('Weekend parking');
  }
});
it('stays absent with no topic', () => {
  expect(renderToStaticMarkup(<Pulse topic="  " first="Sam" />)).toBe('');
});
it('exports a checklist with the chosen public topic, progress and next step', async () => {
  const { briefText } = await import('@/app/c/[code]/pulse');
  const brief = pulseBriefs('Handovers', 'Sam')[2]!;
  const text = briefText(brief, [1], '  Bring a sample  ');
  expect(text).toContain('[ ] 5 min · Walk Sam');
  expect(text).toContain('Handovers');
  expect(text).toContain('[x] 5 min · Discuss');
  expect(text).toContain('My next step: Bring a sample');
  expect(briefText(brief, [], '')).not.toContain('Bring a sample');
});
