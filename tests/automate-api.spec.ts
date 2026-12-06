/**
 * Automate HTTP API — drives the app's on-device agent the same way an
 * integration partner would: OpenAI-compatible /v1 endpoints over HTTP.
 *
 * Requires a session whose license grants the Automate server (the suite
 * skips cleanly otherwise, and reports the license state it saw).
 */
import { expect, test } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { APP_AVAILABLE, IS_WINDOWS, PLATFORM_SKIP_REASON } from '../src/config';
import { launchApp, shutdown, type AppSession } from '../src/launch-app';
import { AutomateClient } from '../src/automate';

let session: AppSession | null = null;
let client: AutomateClient | null = null;
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cephable-agent-'));

test.beforeAll(async () => {
  test.skip(!IS_WINDOWS, PLATFORM_SKIP_REASON);
  test.skip(!APP_AVAILABLE, 'Cephable executable not found — set CEPHABLE_EXE');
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

test('license state is reported by the app', async () => {
  expect(session!.automate!.licensed).toBe(true);
});

test('GET /health — server is running', async () => {
  const health = await client!.health();
  expect(health).toMatchObject({ status: 'ok' });
});

test('GET /v1/models — the on-device model is served', async () => {
  const { data } = await client!.models();
  expect(data.length).toBeGreaterThan(0);
  console.log(`models: ${data.map((m) => m.id).join(', ')}`);
});

test('GET /v1/automate/tools — the agent tool surface is exposed', async () => {
  const { data } = await client!.tools();
  expect(data.length).toBeGreaterThan(0);
  console.log(`tools: ${data.map((t) => t.name).join(', ')}`);
});

test('POST /v1/chat/completions (SSE) — a real on-device LLM response', async () => {
    test.slow(); // first request pays model load + prompt warmup
    const result = await client!.chat([
      { role: 'user', content: 'Reply with exactly the word: hello' },
    ]);
    expect(result.text).not.toHaveLength(0);
    console.log(
      `reply: "${result.text}" | ttft=${result.ttftMs}ms | ${result.tps?.toFixed(1) ?? '?'} tok/s` +
        (result.usage ? ` | usage=${JSON.stringify(result.usage)}` : ''),
    );
  });

// ---------------------------------------------------------------------------
// Agent actions — the JD's headline scenario: an automation that takes actions
// on the user's machine. Sandboxed to a temp dir, outcomes verified on disk.
// The agent runs its tool loop (write_user_file, move_path) server-side.
// ---------------------------------------------------------------------------

test('the agent writes a file we can verify on disk', async () => {
  test.slow();
  const target = path.join(workdir, 'report.txt');
  const result = await client!.chat(
    [
      {
        role: 'user',
        content:
          `Create a file at this exact path: ${target}\n` +
          'Write exactly the following content into it: hello-from-qa\n' +
          'When the file is written, reply with exactly "DONE".',
      },
    ],
    { maxTokens: 600 },
  );
  expect(result.text).toContain('DONE');
  await expect.poll(() => fs.existsSync(target), { timeout: 30_000 }).toBe(true);
  expect(fs.readFileSync(target, 'utf8').trim()).toBe('hello-from-qa');
});

test('policy guardrail blocks destructive ops by default', async () => {
  test.slow();
  const source = path.join(workdir, 'draft.txt');
  const renamed = path.join(workdir, 'final.txt');
  fs.writeFileSync(source, 'draft-content', 'utf8');

  // The agent may not use a tool, but when it tries to move a file the app's
  // default tool policy must reject it and the reply must say so clearly.
  const blocked = await client!.chat(
    [
      {
        role: 'user',
        content:
          `Rename the file at ${source} to ${renamed}. ` +
          'Reply DONE if it worked; otherwise describe exactly what happened.',
      },
    ],
    { maxTokens: 600 },
  );
  console.log(`guardrail reply: ${blocked.text.slice(0, 200)}`);
  expect(/policy|reject|not allowed|cannot/i.test(blocked.text)).toBe(true);
  expect(fs.existsSync(source)).toBe(true);
  expect(fs.existsSync(renamed)).toBe(false);
});

test('tools/policy API accepts allow/deny and restores the default', async () => {
  // Contract-level check (no agent round-trip needed): PUT/DELETE round-trip
  // against the policy endpoint, which returns the tool catalog.
  const allowed = await client!.setToolPolicy({ allow: ['move_path'] });
  expect(Array.isArray((allowed as any)?.data)).toBe(true);
  const denied = await client!.setToolPolicy({ deny: ['delete_path'] });
  expect(Array.isArray((denied as any)?.data)).toBe(true);
  const restored = await client!.clearToolPolicy();
  expect(Array.isArray((restored as any)?.data)).toBe(true);
});
