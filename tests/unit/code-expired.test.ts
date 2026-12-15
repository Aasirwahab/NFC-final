import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CodeExpired } from '@/app/c/[code]/code-expired';

it('tells the prospect the code expired and whom to ask', () => {
  const html = renderToStaticMarkup(createElement(CodeExpired, { first: 'Sam' }));
  expect(html).toContain('This code has expired');
  expect(html).toContain('Ask Sam to show a new one.');
});
