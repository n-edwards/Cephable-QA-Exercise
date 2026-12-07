/**
 * Drives the always-on-top Panel window. Playwright's Electron driver doesn't
 * expose that window, so everything goes through the main process and
 * `webContents.executeJavaScript` / the CDP debugger. The panel is
 * lazy-created and auto-hides, so opening it is best-effort.
 *
 * IMPORTANT: `electronApp.evaluate(fn, arg)` serializes `fn` by source and runs
 * it in the main process, so the callback cannot reference helpers or
 * constants from this module — the panel lookup is spelled out inline in every
 * callback, referencing only the function params.
 */
import type { ElectronApplication } from '@playwright/test';

async function panelEval<T>(app: ElectronApplication, code: string): Promise<T | null> {
  return app.evaluate(async ({ BrowserWindow }: any, c: string) => {
    const w = BrowserWindow.getAllWindows().find(
      (x: any) => x.getTitle().includes('Panel') || (x.webContents.getURL() || '').includes('panel?'),
    );
    return w && !w.webContents.isDestroyed() ? await w.webContents.executeJavaScript(c) : null;
  }, code);
}

/** Forces dark on the panel. It's lazy-created after launch, so the launch-time darkening never reached it. */
async function applyPanelDark(app: ElectronApplication): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }: any) => {
    const w = BrowserWindow.getAllWindows().find(
      (x: any) => x.getTitle().includes('Panel') || (x.webContents.getURL() || '').includes('panel?'),
    );
    if (!w || w.webContents.isDestroyed()) return;
    const dbg = w.webContents.debugger;
    try {
      if (!dbg.isAttached()) dbg.attach('1.3');
      await dbg.sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      });
    } catch {
      /* best effort */
    }
  });
}

/** Finds the panel, expands it if auto-hidden, darkens it, and confirms the chat box exists. */
export async function ensurePanel(app: ElectronApplication): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    const has = (await panelEval<boolean>(app, `!!document.querySelector('textarea')`)) ?? false;
    if (has) {
      await applyPanelDark(app);
      return true;
    }
    await app.evaluate(async ({ BrowserWindow }: any) => {
      const p = BrowserWindow.getAllWindows().find(
        (x: any) => x.getTitle().includes('Panel') || (x.webContents.getURL() || '').includes('panel?'),
      );
      p?.webContents.send('toggle-panel');
    });
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

/** The panel's current body background (to confirm dark mode took). */
export async function panelBodyBg(app: ElectronApplication): Promise<string> {
  return (await panelEval<string>(app, `getComputedStyle(document.body).backgroundColor`)) ?? '';
}

/**
 * Types a command into the panel chat using real CDP text insertion (so the
 * text visibly appears in the field), then presses Send after a short beat.
 */
export async function panelSend(app: ElectronApplication, prompt: string): Promise<string> {
  const typed = (await app.evaluate(
    async ({ BrowserWindow }: any, p: string) => {
      const w = BrowserWindow.getAllWindows().find(
        (x: any) => x.getTitle().includes('Panel') || (x.webContents.getURL() || '').includes('panel?'),
      );
      if (!w || w.webContents.isDestroyed()) return 'no panel';
      const dbg = w.webContents.debugger;
      try {
        if (!dbg.isAttached()) dbg.attach('1.3');
        const focused = await w.webContents.executeJavaScript(`(() => {
          const el = document.querySelector('textarea');
          if (!el) return false;
          el.focus();
          return true;
        })()`);
        if (!focused) return 'no textarea';
        await dbg.sendCommand('Input.insertText', { text: p });
        return 'typed';
      } catch {
        return 'type failed';
      }
    },
    prompt,
  )) as string;
  if (typed !== 'typed') return typed;
  await new Promise((r) => setTimeout(r, 900)); // let the viewer see the text before sending
  return (await panelClickButton(app, 'Send')) ? 'sent' : 'no send button';
}

/**
 * Expands any collapsed "Thinking…" sections. Each button is clicked once
 * (tracked via a data attribute), so repeated calls don't toggle it shut.
 * Returns how many it expanded.
 */
export async function expandThinking(app: ElectronApplication): Promise<number> {
  return (
    (await panelEval<number>(
      app,
      `(() => {
        let n = 0;
        for (const el of document.querySelectorAll('button')) {
          if (/thinking/i.test(el.innerText || '') && !el.dataset.qaExpanded) {
            el.click();
            el.dataset.qaExpanded = '1';
            n++;
          }
        }
        return n;
      })()`,
    )) ?? 0
  );
}

/** Clicks a panel button whose text contains the label. Returns whether it clicked. */
export async function panelClickButton(app: ElectronApplication, label: string): Promise<boolean> {
  return (
    (await panelEval<boolean>(
      app,
      `(() => {
        const b = [...document.querySelectorAll('button')].find((x) => /${label}/i.test(x.innerText || ''));
        if (!b) return false;
        b.click();
        return true;
      })()`,
    )) ?? false
  );
}

/** Reads the latest panel reply text (contains the expected token). */
export async function panelText(app: ElectronApplication): Promise<string> {
  return (
    (await panelEval<string>(
      app,
      `(() => {
        const t = document.body.innerText || '';
        const idx = t.indexOf('hello');
        if (idx >= 0) return t.slice(Math.max(0, idx - 60), idx + 140);
        return t.slice(-400);
      })()`,
    )) ?? ''
  );
}