/**
 * Drives the always-on-top Panel window. Playwright's Electron driver doesn't
 * expose that window, so everything goes through the main process and
 * `webContents.executeJavaScript` — the panel is lazy-created and auto-hides,
 * so opening it is best-effort.
 */
import type { ElectronApplication } from '@playwright/test';

type ElectronModule = { BrowserWindow: any };

async function panelEval<T>(app: ElectronApplication, code: string): Promise<T | null> {
  return app.evaluate(async ({ BrowserWindow }: ElectronModule, c: string) => {
    const w = BrowserWindow.getAllWindows().find(
      (x: any) => x.getTitle().includes('Panel') || (x.webContents.getURL() || '').includes('panel?'),
    );
    return w && !w.webContents.isDestroyed() ? await w.webContents.executeJavaScript(c) : null;
  }, code);
}

/** Finds the panel, expands it if auto-hidden, and confirms the chat box exists. */
export async function ensurePanel(app: ElectronApplication): Promise<boolean> {
  for (let i = 0; i < 20; i++) {
    const found = await panelEval<boolean>(app, `!!document.querySelector('textarea')`);
    if (found) return true;
    // Panel may not exist yet (lazy-created) or be collapsed; toggle it open.
    await app.evaluate(async ({ BrowserWindow }: ElectronModule) => {
      const p = BrowserWindow.getAllWindows().find((x: any) => x.getTitle().includes('Panel'));
      p?.webContents.send('toggle-panel');
    });
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

/** Types a command into the panel chat and presses Send. */
export async function panelSend(app: ElectronApplication, prompt: string): Promise<string> {
  return (
    (await panelEval<string>(
      app,
      `(() => {
        const el = document.querySelector('textarea');
        if (!el) return 'no textarea';
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(el, ${JSON.stringify(prompt)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        const send = [...document.querySelectorAll('button')].find((b) => (b.innerText || '').trim() === 'Send');
        if (!send) return 'no send button';
        send.click();
        return 'sent';
      })()`,
    )) ?? 'panel unavailable'
  );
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
