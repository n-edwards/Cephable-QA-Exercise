/**
 * Accessibility — the product is built on universal design, so the harness
 * verifies the Workspace exposes a meaningful ARIA tree and is usable by
 * keyboard alone.
 */
import { expect, test } from '@playwright/test';
import { APP_AVAILABLE, IS_WINDOWS, PLATFORM_SKIP_REASON } from '../src/config';
import { launchApp, shutdown, type AppSession } from '../src/launch-app';

let session: AppSession | null = null;

test.beforeAll(async () => {
  test.skip(!IS_WINDOWS, PLATFORM_SKIP_REASON);
  test.skip(!APP_AVAILABLE, 'Cephable executable not found — set CEPHABLE_EXE');
  console.log('── Accessibility: checking the Workspace ARIA tree + keyboard flow…');
  session = await launchApp();
  test.skip(
    !session.signedIn,
    'Workspace is showing the sign-in page. Open the app, sign in once, and rerun.',
  );
});

test.afterAll(async () => {
  if (session) await shutdown(session.app);
});

test('Workspace is keyboard-usable and exposes a meaningful accessibility tree', async () => {
  const win = session!.window;
  await win.getByText('Workspace', { exact: true }).first().waitFor();

  const roles = await win.evaluate(() => {
    const count: Record<string, number> = {};
    const add = (r: string) => {
      count[r] = (count[r] ?? 0) + 1;
    };
    for (const el of document.querySelectorAll<HTMLElement>(
      'nav, main, heading, button, a[href], [role], h1, h2, h3',
    )) {
      add((el.getAttribute('role') ?? el.tagName.toLowerCase()).toLowerCase());
    }
    return count;
  });

  // A well-built desktop app exposes landmarks and interactive controls.
  expect((roles.nav ?? 0) + (roles.navigation ?? 0)).toBeGreaterThan(0);
  expect(roles.button ?? 0).toBeGreaterThan(5);
  expect((roles.h1 ?? 0) + (roles.h2 ?? 0) + (roles.h3 ?? 0)).toBeGreaterThan(0);

  // Tab must reach interactive controls with a mouse-less flow.
  await win.keyboard.press('Escape');
  await win.keyboard.press('Tab');
  const active = await win.evaluate(() => document.activeElement?.tagName);
  expect(active).toMatch(/^(BUTTON|A|INPUT|DIV)$/);
});
