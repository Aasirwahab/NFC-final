import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { demoEventName, demoLeadName, demoSessionPrefix } from './seed-demo.mjs';

async function recordDemo() {
  const { values } = parseArgs({
    options: { base: { type: 'string' }, state: { type: 'string' }, out: { type: 'string' } },
  });
  if (!values.base || !values.state || !values.out?.endsWith('.webm')) {
    throw new Error(
      'Usage: record-demo.mjs --base <app-origin> --state <storage.json> --out <demo.webm>',
    );
  }
  const base = URL.parse(values.base);
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.href !== `${base.origin}/`) {
    throw new Error('--base must be an HTTP(S) origin.');
  }

  const { chromium } = await import('playwright')
    .catch(() => import('@playwright/test'))
    .catch(() => import('playwright-core'))
    .catch(() => {
      throw new Error('The recorder requires an existing Playwright installation with Chromium.');
    });

  const viewport = { width: 390, height: 844 };
  const output = resolve(values.out);
  const temp = await mkdtemp(join(tmpdir(), 'insignar-demo-'));
  try {
    const browser = await chromium.launch({
      args: [
        '--no-proxy-server',
        // Also block redirects and browser traffic outside Playwright's request routing.
        '--host-resolver-rules=MAP linkedin.com ~NOTFOUND, MAP *.linkedin.com ~NOTFOUND, MAP linkedin.com. ~NOTFOUND, MAP *.linkedin.com. ~NOTFOUND',
      ],
    });
    try {
      const context = await browser.newContext({
        storageState: values.state,
        viewport,
        isMobile: true,
        hasTouch: true,
        serviceWorkers: 'block',
        recordVideo: { dir: temp, size: viewport },
      });
      await context.route(
        (url) => /(?:^|\.)linkedin\.com\.?$/i.test(url.hostname),
        (route) => route.abort(),
      );
      // Keep live prospect names and notes out of the recording before the first paint.
      await context.addInitScript((prefix) => {
        const installStyle = () => {
          const style = document.createElement('style');
          style.textContent = `
            main > div:has(> section[aria-label="Today"]) > :not(section[aria-label="Today"]),
            main :is(li, article):has(a[href^="/sessions/"][href$="/edit"]):not(:has(a[href^="/sessions/${prefix}"])) {
              display: none !important;
            }
          `;
          document.documentElement.append(style);
        };
        if (document.documentElement) installStyle();
        else {
          const observer = new MutationObserver(() => {
            installStyle();
            observer.disconnect();
          });
          observer.observe(document, { childList: true });
        }
      }, demoSessionPrefix);

      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      await page.goto(new URL('/dashboard', base).href, { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'Today', exact: true }).waitFor();
      const demoLead = page
        .getByRole('link', { name: demoLeadName, exact: true })
        .and(page.locator(`a[href^="/sessions/${demoSessionPrefix}"]`));
      await pause(12_000);
      // Today shows the current event or recent leads. People always has the demo event.
      if (!(await demoLead.isVisible())) {
        await page
          .getByRole('navigation', { name: 'Main' })
          .getByRole('link', { name: 'People', exact: true })
          .tap();
        await page.getByRole('button', { name: demoEventName, exact: true }).tap();
      }
      await demoLead.tap();
      await page.getByRole('link', { name: 'Details', exact: true }).tap();

      const show = async (locator, duration) => {
        await locator.waitFor({ state: 'visible' });
        await locator.evaluate((element) =>
          element.scrollIntoView({ block: 'center', behavior: 'smooth' }),
        );
        await pause(duration);
      };
      await show(page.getByRole('region', { name: 'About them', exact: true }), 17_000);
      await show(page.getByRole('heading', { name: 'Plan', exact: true }).locator('..'), 17_000);
      await page.getByRole('link', { name: 'Their page', exact: true }).tap();
      const prospect = page.locator('[data-rep-preview]');
      await show(prospect.getByRole('heading', { level: 1 }), 13_000);
      await show(prospect.getByRole('region', { name: /^A note from / }), 19_000);
      await page.goBack();
      await page.getByRole('heading', { name: /Demo: Mira Vellin/ }).waitFor();
      await pause(10_000);

      const video = page.video();
      await context.close();
      await mkdir(dirname(output), { recursive: true });
      await video.saveAs(output);
      console.log('Demo video saved.');
    } finally {
      await browser.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

try {
  await recordDemo();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
