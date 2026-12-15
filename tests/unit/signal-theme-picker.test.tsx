import { Children, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { ThemePicker } from '@/app/(app)/settings/theme-picker';
import type { RepTheme } from '@/lib/rep/theme';

const refresh = vi.hoisted(() => vi.fn());
const optimistic = vi.hoisted(() => ({ theme: undefined as RepTheme | undefined }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  startTransition: (work: () => void) => work(),
  useOptimistic: (initialTheme: RepTheme) => [
    optimistic.theme ?? initialTheme,
    (theme: RepTheme) => {
      optimistic.theme = theme;
    },
  ],
}));

afterEach(() => {
  vi.unstubAllGlobals();
  optimistic.theme = undefined;
  refresh.mockClear();
});

it('labels the Appearance section and theme group with the same heading', async () => {
  const { RepThemeShell } = await import('@/app/(app)/rep-theme-shell');
  const html = renderToStaticMarkup(
    <RepThemeShell initialTheme="auto" className="shell">
      <ThemePicker />
    </RepThemeShell>,
  );
  const heading = html.match(/<h2 id="([^"]+)"/)?.[1];
  expect(heading).toBeDefined();
  expect(html).toContain(`aria-labelledby="${heading}"`);
  expect(html).toContain(`role="group" aria-labelledby="${heading}"`);
  expect(html).toContain('aria-pressed="true">auto</button>');
});

it('writes the cookie, updates the shell and pressed state, and follows refreshed theme props', async () => {
  const { RepThemeShell } = await import('@/app/(app)/rep-theme-shell');
  const document = { cookie: '' };
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { location: { protocol: 'https:' } });

  let chooseLight: (() => void) | undefined;
  function PickerProbe() {
    const picker = ThemePicker();
    const [, group] = Children.toArray(picker.props.children);
    if (isValidElement<{ children: React.ReactNode }>(group)) {
      const light = Children.toArray(group.props.children)[0];
      if (isValidElement<{ onClick: () => void }>(light)) chooseLight = light.props.onClick;
    }
    return picker;
  }

  const render = (initialTheme: RepTheme) =>
    renderToStaticMarkup(
      <RepThemeShell initialTheme={initialTheme} className="shell">
        <PickerProbe />
      </RepThemeShell>,
    );

  expect(render('dark')).toContain('aria-pressed="true">dark</button>');
  expect(chooseLight).toBeDefined();
  chooseLight?.();
  expect(document.cookie).toBe(
    'insignar-theme=light; Path=/; Max-Age=31536000; SameSite=Lax; Secure',
  );
  expect(refresh).toHaveBeenCalledOnce();
  const pending = render('dark');
  expect(pending).toContain('data-theme="light"');
  expect(pending).toContain('aria-pressed="true">light</button>');
  document.cookie = '';
  chooseLight?.();
  expect(document.cookie).toBe('');
  expect(refresh).toHaveBeenCalledOnce();

  optimistic.theme = undefined;
  expect(render('light')).toContain('aria-pressed="true">light</button>');
  const refreshed = render('auto');
  expect(refreshed).toContain('data-theme="auto"');
  expect(refreshed).toContain('aria-pressed="true">auto</button>');
  expect(refreshed).toContain('aria-pressed="false">light</button>');
});
