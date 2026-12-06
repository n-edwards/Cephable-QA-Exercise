/**
 * On-device AI — evaluates the same llama.cpp runtime + model the app uses,
 * standalone and repeatable. Four layers:
 *   1. sanity        — the model loads and answers
 *   2. hardware perf — tokens/sec + time-to-first-token on this machine
 *   3. flake report  — N repeats per fixture category, pass rate + CSV
 *   4. resource base — CPU/RAM/GPU sampling during a run, CSV
 *
 * Categories in the flake report span the two things the job cares about:
 * deterministic behavior and non-deterministic (LLM) output.
 */
import { expect, test } from '@playwright/test';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LLAMA_AVAILABLE, resolveLlamaRuntime, APP_EXE, IS_WINDOWS, PLATFORM_SKIP_REASON } from '../src/config';
import { LlamaServer } from '../src/llm';

let server: LlamaServer | null = null;

const FLAKE_SAMPLES = Number(process.env.FLAKE_SAMPLES ?? '3');
const FLAKE_THRESHOLD = Number(process.env.FLAKE_THRESHOLD ?? '0.8');

test.beforeAll(async () => {
  test.skip(!IS_WINDOWS, PLATFORM_SKIP_REASON);
  test.skip(!LLAMA_AVAILABLE, 'llama-server + model not found on this machine — skipping');
  server = new LlamaServer(resolveLlamaRuntime());
  await server.start();
  console.log(`llama-server ${server.runtime.flavor} ready on :${server.port}`);
});

test.afterAll(async () => {
  if (server) await server.stop();
});

// ---------------------------------------------------------------------------
// 1 & 2 — sanity + hardware perf
// ---------------------------------------------------------------------------

test('model sanity — responds to a simple prompt', async () => {
  const r = await server!.complete('Count from 1 to 5, one number per line.');
  expect(r.text).toContain('1');
  expect(r.text).toContain('5');
});

test('hardware perf — tokens/sec and ttft on this machine', async () => {
  const r = await server!.complete(
    'Write a 100-word paragraph about the benefits of on-device AI for accessibility.',
    { maxTokens: 200 },
  );
  console.log(
    `${server!.runtime.flavor} (${server!.runtime.accelerator}): ` +
      `${r.tps?.toFixed(1) ?? '?'} tok/s, ttft ~${r.ttftMs}ms, ${r.usage?.completion_tokens ?? 0} tokens`,
  );
  expect(r.tps).toBeGreaterThan(1);
});

// ---------------------------------------------------------------------------
// 3 — flake report: repeat-run pass rate per category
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

test(
  'flake report — repeat-run pass rate per category (CSV + summary)',
  async () => {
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

// ---------------------------------------------------------------------------
// 4 — resource baseline: CPU/RAM/GPU sampling during a run (CSV)
// ---------------------------------------------------------------------------

function powershell(cmd: string): string {
  try {
    return cp.execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function gpuMetrics(): { util: string; memMb: string } {
  try {
    const out = cp
      .execFileSync('nvidia-smi', ['--query-gpu=utilization.gpu,memory.used', '--format=csv,noheader,nounits'], {
        encoding: 'utf8',
      })
      .trim();
    const [util, mem] = out.split(',');
    return { util: util.trim(), memMb: mem.trim() };
  } catch {
    return { util: '', memMb: '' };
  }
}

test('resource baseline — CPU/RAM/GPU + latency sampled during a run (CSV)', async () => {
  test.slow();
  const pid = server!.pid;
  let lastCpu = 0;
  let lastT = Date.now();

  const sampleRow = () => {
    // llama-server CPU% from process CPU-time deltas
    let cpuPct = '';
    if (pid) {
      const cpuNow = Number(powershell(`(Get-Process -Id ${pid}).CPU`)) || 0;
      const t = Date.now();
      if (lastCpu > 0) cpuPct = (((cpuNow - lastCpu) / (t - lastT)) * 100).toFixed(1);
      lastCpu = cpuNow;
      lastT = t;
    }
    const ramMb = pid ? powershell(`(Get-Process -Id ${pid}).WorkingSet64 / 1MB`) : '';
    const freeMb = ((os.freemem() / 1024 / 1024)).toFixed(0);
    const gpu = gpuMetrics();
    return [Date.now() - runStart, cpuPct, ramMb, freeMb, gpu.util, gpu.memMb].join(',');
  };

  const runStart = Date.now();
  const completion = server!.complete(
    'Write a 100-word paragraph about the benefits of on-device AI for accessibility.',
    { maxTokens: 200 },
  );

  const rows: string[] = [];
  while (Date.now() - runStart < 20_000) {
    rows.push(sampleRow());
    const done = await Promise.race([completion.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 1000))]);
    if (done) break;
  }
  const r = await completion;

  // machine/app metadata (the "header row" for comparison across power modes)
  const gpu = gpuMetrics();
  const meta = [
    `${os.platform()} ${os.arch()}`,
    os.cpus()[0]?.model ?? '',
    gpu.util ? `${os.hostname()}` : 'no-nvidia-gpu',
    `${(os.totalmem() / 1024 / 1024).toFixed(0)} MB`,
    appVersion(),
    server!.runtime.flavor,
  ].join(',');

  const csvPath = 'test-results/perf-baseline.csv';
  fs.mkdirSync('test-results', { recursive: true });
  fs.writeFileSync(
    csvPath,
    `# machine,os,cpu,host,gpu,ram_mb,app_version,llama_flavor\n# ${meta}\n` +
      `ts_ms,cpu_pct,llama_ram_mb,system_free_mb,gpu_util_pct,gpu_mem_mb\n${rows.join('\n')}\n`,
  );
  console.log(
    `baseline: ${rows.length} samples, ${r.tps?.toFixed(1) ?? '?'} tok/s, ttft ~${r.ttftMs}ms -> ${csvPath}`,
  );
  expect(rows.length).toBeGreaterThan(0);
});

function appVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(APP_EXE), 'resources', 'app', 'package.json'), 'utf8'));
    return pkg.version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
