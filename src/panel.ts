/**
 * Drives the always-on-top Panel window as a real Playwright Page. The panel
 * is lazy-created ~3s after launch, and once it exists Playwright tracks it as
 * a Page (URL contains `panel?`), so tests can use real locators: visible
 * `pressSequentially` typing, proper clicks, and `emulateMedia` for dark.
 */
import type { ElectronApplication, Page } from '@playwright/test';

/** Returns the panel Page, or null if the app hasn't created it yet. */
export function findPanelPage(app: ElectronApplication): Page | null {
  return (app.windows() as Page[]).find((p) => p.url().includes('panel?')) ?? null;
}

/** Waits for the panel Page to exist (it's lazy-created) and returns it. */
export async function ensurePanel(app: ElectronApplication): Promise<Page | null> {
  for (let i = 0; i < 15; i++) {
    const page = findPanelPage(app);
    if (page) return page;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}

/**
 * Types a command into the panel chat with real key events (so the text is
 * visibly entered character-by-character), then presses Send after a beat.
 */
export async function panelSend(page: Page, prompt: string): Promise<string> {
  const input = page.locator('textarea');
  try {
    await input.waitFor({ timeout: 5000 });
  } catch {
    return 'no textarea';
  }
  await input.pressSequentially(prompt, { delay: 18 });
  await page.waitForTimeout(900); // let the viewer see the full prompt before it sends
  await page.getByRole('button', { name: 'Send' }).click();
  return 'sent';
}

/**
 * Expands any collapsed "Thinking…" section(s). Each is clicked once (tracked
 * via a data attribute). Returns how many it tried to expand.
 */
export async function expandThinking(page: Page): Promise<number> {
  const buttons = page.locator('button').filter({ hasText: /thinking/i });
  const count = await buttons.count();
  for (let i = 0; i < count; i++) {
    const el = buttons.nth(i);
    if (!(await el.getAttribute('data-qa-pw'))) {
      await el.click({ timeout: 2000 }).catch(() => {});
      await el.evaluate((node) => node.setAttribute('data-qa-pw', 'expanded')).catch(() => {});
    }
  }
  return count;
}

/** Whether a button whose text contains `label` is currently visible. */
export async function panelHasLabel(page: Page, label: string): Promise<boolean> {
  return page
    .getByRole('button', { name: new RegExp(label, 'i') })
    .first()
    .isVisible()
    .catch(() => false);
}

/** Clicks the first visible button whose text contains `label`. */
export async function panelClickLabel(page: Page, label: string): Promise<boolean> {
  const b = page.getByRole('button', { name: new RegExp(label, 'i') }).first();
  try {
    await b.waitFor({ timeout: 1500 });
    await b.click();
    return true;
  } catch {
    return false;
  }
}

/** Reads the panel's visible text (used to find the reply). */
export async function panelText(page: Page): Promise<string> {
  return (await page.evaluate(() => document.body.innerText || '')) ?? '';
}

/** The panel's body background color, to confirm dark mode applied. */
export async function panelBodyBg(page: Page): Promise<string> {
  return (await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) ?? '';
}