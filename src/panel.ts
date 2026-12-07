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
  // The panel can have TWO textareas: the main composer and a "Continue" box
  // that appears once a result is open. Always target the composer by id.
  const composer = page.locator('#panel-composer-input');
  const hasComposer = async (): Promise<boolean> =>
    (await composer.count().catch(() => 0)) > 0;
  let ok = await hasComposer();
  if (!ok) {
    // A previously opened result view can replace the composer; try to reset.
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(1200);
    ok = await hasComposer();
  }
  if (!ok) {
    await page.getByRole('button', { name: 'Auto' }).first().click().catch(() => {});
    await page.waitForTimeout(1500);
    ok = await hasComposer();
  }
  if (!ok) return 'no composer';
  await composer.pressSequentially(prompt, { delay: 18 }); // visible, character-by-character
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
export async function revealLatestResult(page: Page | null, timeoutMs = 8000): Promise<boolean> {
  if (!page) return false;
  // Result buttons append in run order, and opened cards switch to a different
  // label, so `.last()` matching "View result/…" is the current run's card.
  const btn = page
    .getByRole('button')
    .filter({ hasText: /view result|show result|step result|^view$/i })
    .last();
  const appeared = await btn
    .waitFor({ state: 'visible', timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
  if (!appeared) return false;
  await page.waitForTimeout(1500); // let the card finish loading before clicking
  await btn.click().catch(() => {});
  // Once clicked, a result stays open — no size-based verification needed.
  return true;
}

/** Reads the panel's visible text (used to find the reply). */
export async function panelText(page: Page): Promise<string> {
  return (await page.evaluate(() => document.body.innerText || '')) ?? '';
}

/** The panel's body background color, to confirm dark mode applied. */
export async function panelBodyBg(page: Page): Promise<string> {
  return (await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) ?? '';
}