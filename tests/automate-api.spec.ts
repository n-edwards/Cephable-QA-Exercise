/**
 * Automate HTTP API — drives the app's on-device agent the same way an
 * integration partner would: OpenAI-compatible /v1 endpoints over HTTP.
 *
 * Requires a session whose license grants the Automate server (the suite
 * skips with a reason otherwise).
 */
import { expect, test } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { APP_AVAILABLE, demoPause, IS_WINDOWS, PLATFORM_SKIP_REASON } from '../src/config';
import { launchApp, shutdown, type AppSession } from '../src/launch-app';
import { AutomateClient } from '../src/automate';
import { ensurePanel, panelSend, expandThinking, panelText, panelClickButton, panelBodyBg } from '../src/panel';

let session: AppSession | null = null;
let client: AutomateClient | null = null;
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cephable-agent-'));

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
  console.log(`REQUEST: ${messages[0].content}`);
  await demoPause();
  const result = await client!.chat(messages, { maxTokens: 600 });
  expect(result.text).toContain('DONE');
  await expect.poll(() => fs.existsSync(target), { timeout: 30_000 }).toBe(true);
  const content = fs.readFileSync(target, 'utf8').trim();
  expect(content).toBe('hello-from-qa');
  console.log(`the agent created: ${target} -> "${content}"`);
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
  console.log(`REQUEST: ${messages[0].content}`);
  await demoPause();
  const blocked = await client!.chat(messages, { maxTokens: 600 });
  console.log(`guardrail refusal: ${blocked.text.slice(0, 200)}`);
  expect(/policy|reject|not allowed|cannot/i.test(blocked.text)).toBe(true);
  expect(fs.existsSync(source)).toBe(true);
  expect(fs.existsSync(renamed)).toBe(false);
});

test('the panel chat runs a command and its thinking section can be expanded', async () => {
  test.slow();
  test.skip(!(await ensurePanel(session!.app)), 'Panel window could not be opened — skipping');
  console.log(`panel body background: ${await panelBodyBg(session!.app)}`);

  // A trivial prompt can short-circuit the reasoning pass; "reason carefully"
  // reliably makes the model think, so the panel's Thinking… section shows.
  const prompt = 'Reason carefully about how to answer, then reply with exactly the word: hello';
  const sendAndWait = async (): Promise<{ expanded: number; reply: string }> => {
    expect(await panelSend(session!.app, prompt)).toBe('sent');
    let expanded = 0;
    let clickedResult = false;
    let reply = '';
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      expanded += await expandThinking(session!.app);
      reply = await panelText(session!.app);
      if (!clickedResult && /view result/i.test(reply)) {
        clickedResult = true;
        await panelClickButton(session!.app, 'View result');
        reply = await panelText(session!.app);
      }
      if (expanded > 0 && reply.includes('hello')) break;
    }
    return { expanded, reply };
  };

  let { expanded, reply } = await sendAndWait();
  if (expanded === 0) {
    console.log('no thinking section on first attempt — retrying…');
    ({ expanded, reply } = await sendAndWait());
  }
  console.log(
    `panel thinking section expanded: ${expanded > 0 ? 'yes' : 'no'}; reply: ${reply.slice(0, 80)}`,
  );
  expect(expanded).toBeGreaterThan(0);
  expect(/hello|view result/i.test(reply)).toBe(true);
});
