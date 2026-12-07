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
  const hasInput = async (): Promise<boolean> => (await input.count().catch(() => 0)) > 0;
  let ok = await hasInput();
  if (!ok) {
    // A previously opened result view can replace the composer; try to reset.
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(1200);
    ok = await hasInput();
  }
  if (!ok) {
    await page.getByRole('button', { name: 'Auto' }).first().click().catch(() => {});
    await page.waitForTimeout(1500);
    ok = await hasInput();
  }
  if (!ok) return 'no textarea';
  await input.pressSequentially(prompt, { delay: 18 }); // visible, character-by-character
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

/**
 * Opens the newest result card in the panel for whatever command just ran —
 * whether it was typed into the box or driven over the API. Result buttons are
 * appended in run order, so `.last()` is the current run's card. Waits for it
 * to appear (lazy), clicks, and *verifies* the expansion rendered, retrying.
 */
export async function revealLatestResult(page: Page | null): Promise<boolean> {
  if (!page) return false;
  const btn = page
    .getByRole('button')
    .filter({ hasText: /view result|show result|step result|^view$/i })
    .last();
  const appeared = await btn
    .waitFor({ state: 'visible', timeout: 45_000 })
    .then(() => true)
    .catch(() => false);
  if (!appeared) return false;

  for (let attempt = 0; attempt < 5; attempt++) {
    await page.waitForTimeout(2000); // let the lazy result assemble
    const beforeHeight = (await page.evaluate(() => document.body.scrollHeight)) || 0;
    const beforeLen = (await page.evaluate(() => document.body.innerText.length)) || 0;
    await btn.click().catch(() => {});
    for (let w = 0; w < 6; w++) {
      await page.waitForTimeout(1000);
      const aria = await btn.getAttribute('aria-expanded').catch(() => null);
      const len = (await page.evaluate(() => document.body.innerText.length)) || 0;
      const h = (await page.evaluate(() => document.body.scrollHeight)) || 0;
      if (aria === 'true' || len > beforeLen + 40 || h > beforeHeight + 120) return true;
    }
  }
  return false;
}

/** Reads the panel's visible text (used to find the reply). */
export async function panelText(page: Page): Promise<string> {
  return (await page.evaluate(() => document.body.innerText || '')) ?? '';
}

/** The panel's body background color, to confirm dark mode applied. */
export async function panelBodyBg(page: Page): Promise<string> {
  return (await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) ?? '';
}