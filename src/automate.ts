/**
 * A minimal typed client for Cephable's Automate HTTP server — the
 * OpenAI-compatible, on-device agent API the app ships (default port 4317,
 * Bearer-token auth, SSE streaming).
 */
import type { AutomateInfo } from './launch-app';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatResult {
  text: string;
  /** accumulated reasoning/thinking the model emitted before answering, if any */
  reasoning?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  /** time until the first content chunk arrived, in ms */
  ttftMs: number;
  /** measured output tokens/second */
  tps?: number;
}

export class AutomateClient {
  constructor(private info: AutomateInfo) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${this.info.endpoint}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.info.token}`,
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status} on ${path}: ${body.slice(0, 300)}`);
    }
    return (await res.json()) as T;
  }

  health() {
    return this.request<Record<string, unknown>>('/health');
  }

  models() {
    return this.request<{ data: Array<{ id: string; object: string }> }>('/v1/models');
  }

  tools() {
    return this.request<{ data: Array<{ name: string; description: string }> }>('/v1/automate/tools');
  }

  /**
   * Streams an OpenAI-style chat completion and returns the accumulated text.
   * `onProgress` is called at most ~twice a second with elapsed ms and the
   * characters received so far, so a demo can show the thinking/generating
   * phase instead of a silent wait.
   */
  async chat(
    messages: ChatMessage[],
    opts: { maxTokens?: number; temperature?: number; onProgress?: (elapsedMs: number, textLen: number) => void } = {},
  ): Promise<ChatResult> {
    const started = Date.now();
    const onProgress = opts.onProgress;
    const res = await fetch(`${this.info.endpoint}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.info.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'cephable',
        stream: true,
        messages,
        max_tokens: opts.maxTokens ?? 256,
        temperature: opts.temperature ?? 0.7,
      }),
    });
    if (!res.ok || !res.body) {
      throw new Error(`chat completion failed: HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let reasoning = '';
    let usage: ChatResult['usage'];
    let ttftMs: number | undefined;
    let lastProgress = 0;
    const maybeProgress = () => {
      const now = Date.now();
      if (onProgress && now - lastProgress > 500) {
        lastProgress = now;
        onProgress(now - started, text.length);
      }
    };

    const feed = (chunk: string) => {
      buffer += chunk;
      const parts = buffer.split('\n\n');
      buffer = parts.pop() ?? '';
      for (const part of parts) {
        const line = part.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        const evt = JSON.parse(payload);
        const delta = evt?.choices?.[0]?.delta;
        if (delta?.content) {
          if (ttftMs === undefined) ttftMs = Date.now() - started;
          text += delta.content;
        }
        if (delta?.reasoning_content) reasoning += delta.reasoning_content;
        if (evt?.usage) usage = evt.usage;
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      feed(decoder.decode(value, { stream: true }));
      maybeProgress();
    }
    feed(decoder.decode());
    maybeProgress();

    const genMs = Date.now() - started - (ttftMs ?? 0);
    const tps = usage?.completion_tokens && genMs > 0 ? (usage.completion_tokens / genMs) * 1000 : undefined;
    return { text: text.trim(), reasoning: reasoning.trim() || undefined, usage, ttftMs: ttftMs ?? Date.now() - started, tps };
  }
}
