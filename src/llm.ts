/**
 * Runs the on-device LLM directly with the same llama.cpp binaries and model
 * the app ships with — independent of the app UI, so we can evaluate the
 * model and profile hardware in a controlled way.
 */
import { spawn, type ChildProcess } from 'child_process';
import { llamaPort, resolveLlamaRuntime, type LlamaRuntime } from './config';

export interface LlamaResult {
  text: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  ttftMs?: number;
  tps?: number;
  /** the raw completion body (useful for evals of reasoning/thinking fields) */
  raw?: any;
}

export class LlamaServer {
  readonly port: number;
  private proc: ChildProcess | null = null;
  private logs: string[] = [];

  constructor(public runtime: LlamaRuntime) {
    this.port = llamaPort();
  }

  /** PID of the llama-server process (for resource sampling). */
  get pid(): number | undefined {
    return this.proc?.pid;
  }

  /** Spawns llama-server and waits until its /health endpoint responds. */
  async start(): Promise<void> {
    const args = [
      '-m', this.runtime.modelFile,
      '--host', '127.0.0.1',
      '--port', String(this.port),
      '--parallel', '1',
      '--jinja',
      '-c', '8192',
      '-b', '512',
      '--n-predict', '512',
    ];
    if (this.runtime.accelerator === 'cuda') args.push('-ngl', 'auto');

    this.proc = spawn(this.runtime.serverExe, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc.stdout?.on('data', (d) => this.push(d));
    this.proc.stderr?.on('data', (d) => this.push(d));

    await this.waitReady(90_000);
  }

  private push(d: Buffer) {
    const s = d.toString().trim();
    if (s) this.logs.push(s);
  }

  private async waitReady(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) return;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`llama-server not ready in ${timeoutMs}ms. Last logs:\n${this.logs.slice(-20).join('\n')}`);
  }

  /** A single non-streamed completion. */
  async complete(
    prompt: string,
    opts: { maxTokens?: number; temperature?: number; system?: string } = {},
  ): Promise<LlamaResult> {
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'local',
        messages: [
          ...(opts.system ? [{ role: 'system', content: opts.system }] : []),
          { role: 'user', content: prompt },
        ],
        max_tokens: opts.maxTokens ?? 256,
        temperature: opts.temperature ?? 0.5,
        stream: false,
      }),
    });
    if (!res.ok) throw new Error(`completion failed: HTTP ${res.status}`);
    const body: any = await res.json();
    const usage = body?.usage;
    const msg = body?.choices?.[0]?.message ?? {};
    const genMs = Date.now() - started;
    return {
      text: (msg.content ?? '').trim(),
      usage,
      ttftMs: genMs,
      tps: usage?.completion_tokens && genMs > 0 ? (usage.completion_tokens / genMs) * 1000 : undefined,
      raw: body,
    };
  }

  async stop(): Promise<void> {
    if (!this.proc) return;
    this.proc.kill();
    await new Promise((r) => this.proc?.once('exit', r));
    this.proc = null;
  }

  recentLogs(n = 10): string {
    return this.logs.slice(-n).join('\n');
  }
}

export { resolveLlamaRuntime };
