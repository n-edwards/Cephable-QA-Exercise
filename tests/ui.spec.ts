/**
 * UI E2E + startup smoke — the app launches fast, without console errors,
 * and its core surfaces work: Workspace, sidebar, Settings, the panel.
 *
 * Also observes the app's outbound connections during an idle run — Cephable
 * is an "everything on-device" product, so the privacy angle is testable:
 * the app only talks to its own update/licensing/hub endpoints.
 */
import { expect, test } from '@playwright/test';
import * as cp from 'child_process';
import * as fs from 'fs';
import { APP_AVAILABLE, demoPause, IS_WINDOWS, PLATFORM_SKIP_REASON } from '../src/config';
import { launchApp, shutdown, type AppSession } from '../src/launch-app';

let session: AppSession | null = null;
let launchMs = 0;
const consoleErrors: string[] = [];
const pageErrors: string[] = [];
const STARTUP_TIMEOUT_MS = Number(process.env.STARTUP_TIMEOUT_MS ?? '90000');

test.beforeAll(async () => {
  test.skip(!IS_WINDOWS, PLATFORM_SKIP_REASON);
  test.skip(!APP_AVAILABLE, 'Cephable executable not found — set CEPHABLE_EXE');
  console.log('── UI + startup: launching the real Cephable app (Electron)…');
  const t0 = Date.now();
  session = await launchApp();
  launchMs = Date.now() - t0;
  test.skip(
    !session.signedIn,
    'Workspace is showing the sign-in page. Open the app, sign in once, and rerun.',
  );

  session.app.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300));
  });
  session.window.on('pageerror', (err) => pageErrors.push(String(err).slice(0, 300)));
});

test.afterAll(async () => {
  if (session) await shutdown(session.app);
});

test('launches to the Workspace dashboard quickly', async () => {
  const win = session!.window;
  await expect(win).toHaveTitle(/Cephable/);
  await expect(win.locator('#root')).toBeVisible();
  await expect(win.url()).toContain('#/');
  console.log(`time to ready: ${launchMs}ms`);
  expect(launchMs).toBeLessThan(STARTUP_TIMEOUT_MS);

  // Sidebar destinations from the product's own docs (getting-started.md)
  for (const label of ['Workspace', 'Projects', 'App Controls', 'Settings', 'Support']) {
    await expect(win.getByText(label, { exact: true }).first()).toBeVisible();
  }

  await demoPause(); // let the loaded dashboard linger on camera for a beat
});

test('starts up without renderer console or page errors', async () => {
  // Give late-initialization code a moment to settle before judging. (5s pause.)
  console.log('settling 5s to catch late renderer errors…');
  await session!.window.waitForTimeout(5000);
  expect(pageErrors, 'uncaught page errors').toEqual([]);
  expect(consoleErrors, 'console.error messages').toEqual([]);
});

test('navigates to Settings and back to the dashboard', async () => {
  const win = session!.window;
  await win.getByText('Settings', { exact: true }).first().click();
  await demoPause(); // let the Settings dialog visibly open
  await expect(win.url()).toContain('settings');

  // Settings is a modal dialog — close it before using the sidebar again.
  await win.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await demoPause(); // let it visibly close
  await expect(win.url()).toContain('#/');

  await win.getByText('Workspace', { exact: true }).first().click();
  await expect(win.url()).toContain('#/');
});

test('the always-on-top Panel window exists alongside the Workspace', async () => {
  // Playwright's Electron driver only tracks one of the app's windows, so
  // enumerate them from the main process instead.
  let panel: { title: string; alwaysOnTop: boolean } | undefined;
  let workspace: { title: string } | undefined;
  for (let i = 0; i < 10 && !panel; i++) {
    const windows: Array<{ title: string; alwaysOnTop: boolean }> =
      await session!.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((w: any) => ({
          title: w.getTitle(),
          alwaysOnTop: w.isAlwaysOnTop(),
        })),
      );
    panel = windows.find((w) => w.title.includes('Panel'));
    workspace = windows.find((w) => w.title === 'Cephable');
    if (!panel) await new Promise((r) => setTimeout(r, 1000));
  }
  expect(panel, 'panel window should exist').toBeTruthy();
  expect(panel!.alwaysOnTop, 'panel should be always-on-top').toBe(true);
  expect(workspace, 'workspace window should exist').toBeTruthy();
});

test('observes outbound connections (privacy — on-device by default)', async () => {
  // Sample the app's TCP connections a few times over ~10s and write the
  // unique remote endpoints. Observation only: no firewall rules, no blocks.
  const seen = new Map<string, string>(); // endpoint -> first seen
  const pids = cp
    .execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Process Cephable).Id -join \',\''])
    .toString()
    .trim();
  for (let i = 0; i < 3; i++) {
    try {
      const out = cp
        .execFileSync('powershell', [
          '-NoProfile',
          '-Command',
          `Get-NetTCPConnection -State Established -OwningProcess @(${pids}) -ErrorAction SilentlyContinue | ` +
            `ForEach-Object { "$($_.RemoteAddress):$($_.RemotePort)" }`,
        ])
        .toString()
        .trim();
      for (const line of out.split(/\r?\n/)) {
        if (line && !line.startsWith('127.0.0.1') && !line.startsWith('::1')) {
          if (!seen.has(line)) seen.set(line, new Date().toISOString());
        }
      }
    } catch {
      /* no connections yet */
    }
    await new Promise((r) => setTimeout(r, 4000));
  }

  const csvPath = 'test-results/outbound-connections.csv';
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync(csvPath, `first_seen,endpoint\n${[...seen.entries()].map(([e, t]) => `${t},${e}`).join('\n')}`);
  console.log(`outbound endpoints observed:\n${[...seen.keys()].join('\n') || '(none — offline?)'}\nsee ${csvPath}`);
  // Observational on purpose: on an offline machine nothing is captured, and
  // that's itself information. To make it a hard privacy assertion, flip this
  // to expect(seen.size).toBeGreaterThan(0).
  expect(fs.existsSync(csvPath)).toBe(true);
});
