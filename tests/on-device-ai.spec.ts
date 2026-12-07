/**
 * On-device AI — evaluates the same llama.cpp runtime + model the app uses,
 * standalone and repeatable. Two layers:
 *   1. loads + generates  — model loads, answers, and we get perf numbers
 *   2. flake report        — repeat-run pass rate per fixture category (CSV)
 *
 * Categories in the flake report span the two things the job cares about:
 * deterministic behavior and non-deterministic (LLM) output.
 */
import { expect, test } from '@playwright/test';
import * as fs from 'fs';
import { LLAMA_AVAILABLE, resolveLlamaRuntime, IS_WINDOWS, PLATFORM_SKIP_REASON } from '../src/config';
import { LlamaServer } from '../src/llm';

let server: LlamaServer | null = null;

const FLAKE_SAMPLES = Number(process.env.FLAKE_SAMPLES ?? '3');
const FLAKE_THRESHOLD = Number(process.env.FLAKE_THRESHOLD ?? '0.8');

test.beforeAll(async () => {
  test.skip(!IS_WINDOWS, PLATFORM_SKIP_REASON);
  test.skip(!LLAMA_AVAILABLE, 'llama-server + model not found on this machine — skipping');
  console.log('── On-device AI: starting the app\u2019s own llama-server + Gemma model directly…');
  server = new LlamaServer(resolveLlamaRuntime());
  await server.start();
  console.log(`llama-server ${server.runtime.flavor} ready on :${server.port}`);
});

test.afterAll(async () => {
  if (server) await server.stop();
});

test('model loads, generates, and reports tokens/sec + ttft', async () => {
  const r = await server!.complete(
    'Write a 100-word paragraph about the benefits of on-device AI for accessibility.',
    { maxTokens: 200 },
  );
  expect(r.text.length).toBeGreaterThan(0);
  expect(r.tps).toBeGreaterThan(1);
  console.log(
    `${server!.runtime.flavor} (${server!.runtime.accelerator}): ` +
      `${r.tps?.toFixed(1) ?? '?'} tok/s, ttft ~${r.ttftMs}ms, ${r.usage?.completion_tokens ?? 0} tokens`,
  );
});

// ---------------------------------------------------------------------------
// Flake report — repeat-run pass rate per category
// ---------------------------------------------------------------------------

interface Fixture {
  category: string;
  prompt: string;
  system?: string;
  maxTokens: number;
  /** returns whether the output satisfied the rubric */
  rubric: (text: string) => boolean;
}

const FIXTURES: Fixture[] = [
  {
    category: 'deterministic',
    prompt: 'Count from 1 to 5, one number per line.',
    maxTokens: 256,
    rubric: (t) => t.includes('1') && t.includes('5'),
  },
  {
    category: 'rewrite',
    prompt: 'Rewrite this more formally, preserving the meaning:\n"the team met on tuesday and talked about the launch plan for the new app"',
    maxTokens: 1200, // reasoning model: needs budget to think, then answer
    system:
      'You are a writing assistant. Output ONLY the rewritten text. No preamble, no options, no explanations.',
    rubric: (t) =>
      t.length >= 25 && t.length <= 400 && !/talked/i.test(t) && !/^here are/i.test(t) &&
      /team|app|plan|launch|meeting/i.test(t),
  },
  {
    category: 'summarize',
    prompt:
      'Summarize this paragraph in at most two sentences:\n"On-device AI keeps a persons data local, works offline, and can be faster than the cloud for short tasks, but it is limited by the hardware it runs on and cannot use the latest models without an internet connection."',
    maxTokens: 1200,
    system: 'You are a summarizer. Output ONLY the summary, at most two sentences.',
    rubric: (t) => t.length >= 20 && t.length <= 340 && /offline|local|device|hardware|cloud/i.test(t),
  },
];

test('flake report — repeat-run pass rate per category (CSV + summary)', async () => {
  test.slow();
  const rows: string[] = [];
  const summary: Record<string, { pass: number; total: number }> = {};
  for (const fx of FIXTURES) {
    for (let i = 0; i < FLAKE_SAMPLES; i++) {
      const r = await server!.complete(fx.prompt, {
        maxTokens: fx.maxTokens,
        system: fx.system,
      });
      const pass = fx.rubric(r.text);
      summary[fx.category] ??= { pass: 0, total: 0 };
      summary[fx.category].total++;
      if (pass) summary[fx.category].pass++;
      rows.push(
        [fx.category, i + 1, pass ? 'pass' : 'fail', r.text.length, r.usage?.completion_tokens ?? '', r.ttftMs ?? '', r.tps?.toFixed(1) ?? ''].join(','),
      );
    }
  }

  const csvPath = 'test-results/flake-report.csv';
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync(csvPath, `category,sample,pass,text_len,tokens,ttft_ms,tps\n${rows.join('\n')}`);

  // overall pass rate across all samples
  const overall = Object.values(summary).reduce((acc, s) => acc + s.pass, 0);
  const overallTotal = Object.values(summary).reduce((acc, s) => acc + s.total, 0);
  const rate = overallTotal ? overall / overallTotal : 0;

  console.log(
    `flake report (${FLAKE_SAMPLES} samples/category):\n` +
      Object.entries(summary)
        .map(([c, s]) => `  ${c}: ${s.pass}/${s.total} = ${((s.pass / s.total) * 100).toFixed(0)}%`)
        .join('\n') +
      `\n  overall: ${(rate * 100).toFixed(0)}% (threshold ${FLAKE_THRESHOLD * 100}%) -> ${csvPath}`,
  );
  expect(rate).toBeGreaterThanOrEqual(FLAKE_THRESHOLD);
});
