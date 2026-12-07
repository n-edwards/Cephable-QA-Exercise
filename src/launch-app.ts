/**
 * Launches the real Cephable app with Playwright's Electron driver and
 * exposes helpers to talk to it.
 *
 * We reuse the app's own userData, so the logged-in session (and any
 * downloaded models) carry over. The Automate HTTP server is then enabled
 * through the app's own IPC so we can drive the on-device agent over HTTP.
 */
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import * as cp from 'child_process';
import { APP_EXE, AUTOMATE_PORT } from './config';

export interface AutomateInfo {
  port: number;
  token: string;
  endpoint: string;
  licensed: boolean;
}

export interface AppSession {
  app: ElectronApplication;
  /** the Workspace (main) window */
  window: Page;
  automate: AutomateInfo | null;
  /** false when the Workspace landed on the sign-in page (session expired) */
  signedIn: boolean;
}

/** Renderer has nodeIntegration, so `require('electron')` works in page context. */

export function isAppRunning(): boolean {
  try {
    const out = cp.execFileSync('tasklist', ['/FI', 'IMAGENAME eq Cephable.exe'], { encoding: 'utf8' });
    return /Cephable\.exe/.test(out);
  } catch {
    return false;
  }
}

/**
 * Some dev environments set ELECTRON_RUN_AS_NODE=1 (it makes the Electron
 * binary behave like plain Node and reject Chromium switches). Strip it so
 * Cephable launches as a real desktop app.
 */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/** Finds the Workspace window (panel/command windows share the same html but different hash routes). */
async function workspaceWindow(app: ElectronApplication): Promise<Page> {
  for (let i = 0; i < 40; i++) {
    const win = app.windows().find((p) => {
      const u = p.url();
      return (
        u.includes('index.html') &&
        !u.includes('#/panel') &&
        !u.includes('command-feed') &&
        !u.includes('browser-window') &&
        !u.includes('overlay')
      );
    });
    if (win) return win;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('Workspace window did not appear within 20s');
}

export async function launchApp(): Promise<AppSession> {
  if (isAppRunning()) {
    throw new Error(
      'A Cephable instance is already running. Close it first — the app enforces a single instance, ' +
        'so a second launch would just forward args to the running copy.',
    );
  }

  const app = await electron.launch({ executablePath: APP_EXE, args: [], env: cleanEnv() });
  const window = await workspaceWindow(app);
  await window.waitForLoadState('domcontentloaded');
  await window.waitForSelector('#root', { timeout: 30_000 });

  // The app's theme is "system" (follows prefers-color-scheme), but our
  // debugging flags make it resolve to light. Force dark so an automated run
  // matches a normal launch and the demo reads like the product's intended
  // look. Best-effort: never fail the launch over a theme detail.
  await window.emulateMedia({ colorScheme: 'dark' }).catch(() => {});
  await forceDarkOnAllWindows(app).catch(() => {});

  // Left-align the Workspace so a screen recording is predictable.
  await app
    .evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w: any) => w.getTitle() === 'Cephable');
      if (win) win.setPosition(0, Math.max(0, win.getPosition()[1]));
    })
    .catch(() => {});

  // The Workspace renders a sign-in page when the user session has expired.
  // The harness reuses userData, so signing in once in the app fixes it for
  // every later run. Detect it so suites can skip with a clear reason.
  const onLogin = window.url().includes('#/login');
  const bodyHasSignIn = await window
    .evaluate(() => document.body?.innerText?.toLowerCase().includes('sign in') ?? false)
    .catch(() => false);
  const signedIn = !onLogin && !bodyHasSignIn;

  // The Automate server's license check lives in the main process (driven by
  // the SignalR license update), so it can be enabled even when the Workspace
  // renderer is showing the sign-in page. The UI suites skip on !signedIn.
  const automate = await enableAutomateServer(window);
  return { app, window, automate, signedIn };
}

/**
 * `emulateMedia` above only reaches windows Playwright tracks (the Workspace).
 * The always-on-top Panel is a separate window the Electron driver doesn't
 * expose, so darken it (and any other window) directly via CDP emulation from
 * the main process. Windows Playwright already holds are skipped.
 */
async function forceDarkOnAllWindows(app: ElectronApplication): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows() as any[]) {
      try {
        if (w.webContents.isDestroyed()) continue;
        w.webContents.debugger.attach('1.3');
        await w.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-color-scheme', value: 'dark' }],
        });
        w.webContents.debugger.detach();
      } catch {
        /* already has a debugger (Playwright) — fine */
      }
    }
  });
}

/** Enables the Automate HTTP server via the app's IPC and returns its state. */
async function enableAutomateServer(window: Page): Promise<AutomateInfo | null> {
  try {
    const invoke = (channel: string, ...args: unknown[]) =>
      window.evaluate(
        ({ channel, args }) => (window as any).require('electron').ipcRenderer.invoke(channel, ...args),
        { channel, args },
      );

    // The license (isEmployeeAccess) arrives over SignalR a couple of seconds
    // after startup, so poll until it lands or the timeout hits.
    let state: any = null;
    for (let i = 0; i < 20; i++) {
      state = await invoke('automate-http-server-get-state');
      if (state?.licensed) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!state?.licensed) return null;

    const after: any = state.enabled ? state : await invoke('automate-http-server-set-enabled', true);

    return {
      port: after.port ?? AUTOMATE_PORT,
      token: after.token ?? '',
      endpoint: after.endpoint ?? `http://127.0.0.1:${after.port ?? AUTOMATE_PORT}`,
      licensed: Boolean(after.licensed),
    };
  } catch {
    return null; // unlicensed session or server unavailable — suites adapt
  }
}

export function shutdown(app: ElectronApplication): Promise<void> {
  return app.close().catch(() => undefined);
}
