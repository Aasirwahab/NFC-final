import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { expect, it } from 'vitest';
import { OtherBrowser } from '@/app/c/[code]/other-browser';

it('tells a stranger the page opened elsewhere without naming the rep', () => {
  const html = renderToStaticMarkup(createElement(OtherBrowser));
  expect(html).toContain('opened on another browser');
  expect(html).toContain('the person who shared it');
});
