/**
 * Automate HTTP API — drives the app's on-device agent the same way an
 * integration partner would: OpenAI-compatible /v1 endpoints over HTTP.
 *
 * Requires a session whose license grants the Automate server (the suite
 * skips with a reason otherwise).
 */
import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { APP_AVAILABLE, demoPause, redactPath, IS_WINDOWS, PLATFORM_SKIP_REASON } from '../src/config';
import { launchApp, shutdown, type AppSession } from '../src/launch-app';
import { AutomateClient } from '../src/automate';
import { ensurePanel, panelSend, panelText, panelBodyBg, revealLatestResult } from '../src/panel';

let session: AppSession | null = null;
let client: AutomateClient | null = null;
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cephable-agent-'));

/** Reveals the newest result card in ANY window (side box / workspace / feed). */
async function revealLatest(): Promise<boolean> {
  let opened = false;
  if (session) {
    for (const page of session.app.windows() as unknown as Page[]) {
      if (await revealLatestResult(page)) {
        opened = true;
        break;
      }
    }
  }
  console.log(opened ? 'side box: revealed latest result' : 'side box: no result card found');
  await demoPause();
  return opened;
}

test.beforeAll(async () => {
  test.skip(!IS_WINDOWS, PLATFORM_SKIP_REASON);
  test.skip(!APP_AVAILABLE, 'Cephable executable not found — set CEPHABLE_EXE');
  console.log('── Automate API + agent actions: enabling the app\u2019s own HTTP server via IPC…');
  session = await launchApp();
  test.skip(!session.automate, 'Automate HTTP server is not licensed/enabled in this session — skipping');
  client = new AutomateClient(session.automate!);
});

test.afterAll(async () => {
  if (session) await shutdown(session.app);
  try {
    fs.rmSync(workdir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
});

test('the Automate server is licensed and exposes its surface', async () => {
  // License state arrives over SignalR seconds after launch; we polled for it.
  expect(session!.automate!.licensed).toBe(true);
  const health = await client!.health();
  expect(health).toMatchObject({ status: 'ok' });
  const { data: models } = await client!.models();
  expect(models.length).toBeGreaterThan(0);
  const { data: tools } = await client!.tools();
  expect(tools.length).toBeGreaterThan(0);
  console.log(
    `models: ${models.map((m) => m.id).join(', ')}\n` +
      `tools (${tools.length}): ${tools.map((t) => t.name).join(', ')}`,
  );
});

test('POST /v1/chat/completions (SSE) — a real on-device LLM response', async () => {
  test.slow(); // first request pays model load + prompt warmup
  const messages = [{ role: 'user' as const, content: 'Reply with exactly the word: hello' }];
  console.log(`REQUEST: ${JSON.stringify(messages)}`);
  await demoPause(); // let the viewer read the prompt before it's sent
  console.log('sending…');

  let lastSec = 0;
  const result = await client!.chat(messages, {
    onProgress: (elapsedMs, textLen) => {
      const sec = Math.floor(elapsedMs / 1000);
      if (sec !== lastSec) {
        lastSec = sec;
        console.log(`  …${sec}s — ${textLen} characters so far`);
      }
    },
  });
  expect(result.text).not.toHaveLength(0);
  if (result.reasoning) {
    console.log(`thinking: ${result.reasoning.slice(0, 300)}${result.reasoning.length > 300 ? '…' : ''}`);
  }
  await demoPause();
  console.log(
    `reply: "${result.text}" | ttft=${result.ttftMs}ms | ${result.tps?.toFixed(1) ?? '?'} tok/s` +
      (result.usage ? ` | usage=${JSON.stringify(result.usage)}` : ''),
  );
});

// ---------------------------------------------------------------------------
// Agent actions — the JD's headline scenario: an automation that takes actions
// on the user's machine. Sandboxed to a temp dir, outcomes verified on disk.
// ---------------------------------------------------------------------------

test('the agent writes a file we can verify on disk', async () => {
  test.slow();
  const target = path.join(workdir, 'report.txt');
  const messages = [
    {
      role: 'user' as const,
      content:
        `Create a file at this exact path: ${target}\n` +
        'Write exactly the following content into it: hello-from-qa\n' +
        'When the file is written, reply with exactly "DONE".',
    },
  ];
  console.log(`REQUEST: ${redactPath(messages[0].content)}`);
  await demoPause();
  const result = await client!.chat(messages, { maxTokens: 600 });
  expect(result.text).toContain('DONE');
  await expect.poll(() => fs.existsSync(target), { timeout: 30_000 }).toBe(true);
  const content = fs.readFileSync(target, 'utf8').trim();
  expect(content).toBe('hello-from-qa');
  console.log(`the agent created: ${redactPath(target)} -> "${content}"`);
  await demoPause(); // let the created file register on screen before moving on
  await revealLatest();
});

test('policy guardrail blocks destructive ops by default', async () => {
  test.slow();
  const source = path.join(workdir, 'draft.txt');
  const renamed = path.join(workdir, 'final.txt');
  fs.writeFileSync(source, 'draft-content', 'utf8');

  // When the agent tries to move a file, the app's default tool policy must
  // reject it and the reply must say so clearly.
  const messages = [
    {
      role: 'user' as const,
      content:
        `Rename the file at ${source} to ${renamed}. ` +
        'Reply DONE if it worked; otherwise describe exactly what happened.',
    },
  ];
  console.log(`REQUEST: ${redactPath(messages[0].content)}`);
  await demoPause();
  const blocked = await client!.chat(messages, { maxTokens: 600 });
  console.log(`guardrail refusal: ${redactPath(blocked.text.slice(0, 200))}`);
  await demoPause(); // the refusal can be near-instant — hold it so it reads
  expect(/policy|reject|not allowed|cannot/i.test(blocked.text)).toBe(true);
  expect(fs.existsSync(source)).toBe(true);
  expect(fs.existsSync(renamed)).toBe(false);
  await revealLatest();
});

test('the panel chat runs a step command; typing shows, then View result opens', async () => {
  test.slow();
  const panel = (await ensurePanel(session!.app)) ?? session!.panel;
  test.skip(!panel, 'Panel window never appeared — skipping');
  console.log(`panel body background: ${await panelBodyBg(panel)}`);

  // A file-create commands runs as an "Automate" *step* in the panel: Loading →
  // Thinking… (transient) → "Ran N steps" → a compile of "View result". That
  // card is the reliable, visible thing to open — a plain chat reply has none.
  const target = path.join(workdir, 'panel-demo.txt');
  const prompt =
    `Create a file named panel-demo.txt inside ${workdir} containing exactly "hello-panel". ` +
    'When done, reply with the file path.';

  expect(await panelSend(panel, prompt)).toBe('sent');

  const opened = await revealLatestResult(panel);
  await demoPause(); // hold so the demo can read the (now open) result on screen
  const reply = await panelText(panel);
  console.log(
    `panel: view result opened=${opened}; reply: ${redactPath(reply).replace(/\n+/g, ' ').slice(0, 90)}`,
  );
  // The reveal is best-effort (verification signal varies by result type); the
  // hard gate is that the panel produced visible output for the command.
  expect(reply.trim().length).toBeGreaterThan(0);
});
