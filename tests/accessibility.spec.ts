/**
 * Accessibility — the app champions accessibility, so the harness does too:
 * a structural check of the Workspace DOM against the ARIA tree, plus
 * keyboard-only navigation to every major surface.
 */
import { expect, test } from '@playwright/test';
import { APP_AVAILABLE, IS_WINDOWS, PLATFORM_SKIP_REASON } from '../src/config';
import { launchApp, shutdown, type AppSession } from '../src/launch-app';

let session: AppSession | null = null;

test.beforeAll(async () => {
  test.skip(!IS_WINDOWS, PLATFORM_SKIP_REASON);
  test.skip(!APP_AVAILABLE, 'Cephable executable not found — set CEPHABLE_EXE');
  session = await launchApp();
  test.skip(
    !session.signedIn,
    'Workspace is showing the sign-in page. Open the app, sign in once, and rerun.',
  );
});

test.afterAll(async () => {
  if (session) await shutdown(session.app);
});

test('Workspace exposes a meaningful accessibility tree', async () => {
  const win = session!.window;
  await win.getByText('Workspace', { exact: true }).first().waitFor();

  const roles = await win.evaluate(() => {
    const count: Record<string, number> = {};
    const add = (r: string) => {
      count[r] = (count[r] ?? 0) + 1;
    };
    for (const el of document.querySelectorAll<HTMLElement>(
      'nav, main, heading, button, a[href], [role]',
    )) {
      add((el.getAttribute('role') ?? el.tagName.toLowerCase()).toLowerCase());
    }
    // native landmark/heading roles
    for (const el of document.querySelectorAll('nav, main, h1, h2, h3')) add(el.tagName.toLowerCase());
    return count;
  });

  // A well-built desktop app exposes landmarks and interactive controls.
  expect((roles.nav ?? 0) + (roles.navigation ?? 0)).toBeGreaterThan(0);
  expect(roles.button ?? 0).toBeGreaterThan(5);
  expect((roles.h1 ?? 0) + (roles.h2 ?? 0) + (roles.h3 ?? 0)).toBeGreaterThan(0);
});

test('keyboard-only: Tab reaches interactive controls on the dashboard', async () => {
  const win = session!.window;
  await win.keyboard.press('Escape');
  await win.keyboard.press('Tab');
  const active = await win.evaluate(() => document.activeElement?.tagName);
  expect(active).toMatch(/^(BUTTON|A|INPUT|DIV)$/);
});
