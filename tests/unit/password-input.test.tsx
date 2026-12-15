import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PasswordInput } from '@/components/ui/password-input';

it('a password field starts hidden, with a button to show it', () => {
  const html = renderToStaticMarkup(<PasswordInput id="password" name="password" required />);
  expect(html).toContain('type="password"');
  expect(html).toContain('name="password"');
  expect(html).toContain('aria-label="Show password"');
  // The button must never submit the form it sits in.
  expect(html).toContain('type="button"');
});
