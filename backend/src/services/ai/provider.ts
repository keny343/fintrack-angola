/**
 * OpenAI-compatible chat client. Narration and the assistant both go through
 * here, so a route never speaks to the vendor itself.
 *
 * The key, the base URL and the model come from the environment. Nothing in
 * this module logs the key or the message text.
 */

export type AiTurn = { role: 'system' | 'user' | 'assistant'; content: string };

export type AiProvider = {
  name: string;
  complete(input: {
    messages: AiTurn[];
    maxTokens: number;
    temperature?: number;
    timeoutMs?: number;
  }): Promise<string>;
  stream(input: {
    messages: AiTurn[];
    maxTokens: number;
    temperature?: number;
    timeoutMs?: number;
  }): AsyncGenerator<string>;
};

const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

/** Dashboard narration must not inherit the longer chat timeout. */
export function narrationTimeoutMs(): number {
  const configured = Number(process.env.AI_TIMEOUT_MS || 8000);
  const value = Number.isFinite(configured) && configured > 0 ? configured : 8000;
  return Math.min(value, 8000);
}

export function chatTimeoutMs(): number {
  const configured = Number(process.env.AI_TIMEOUT_MS || 60_000);
  return Number.isFinite(configured) && configured > 0 ? configured : 60_000;
}

/** Chat length. Narration keeps its own cap of 250 tokens. */
export function chatMaxTokens(): number {
  const configured = Number(process.env.AI_MAX_TOKENS || 1024);
  const value = Number.isFinite(configured) && configured > 0 ? configured : 1024;
  return Math.min(value, 1024);
}

function logProvider(event: string, fields: Record<string, string | number>): void {
  console.info(JSON.stringify({ event, ...fields }));
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

export function createAiProvider(): AiProvider | null {
  const apiKey = process.env.AI_API_KEY?.trim();
  if (!apiKey) return null;

  const baseUrl = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').trim().replace(/\/+$/, '');
  const model = (process.env.AI_MODEL || 'gpt-4o-mini').trim();

  async function call(input: {
    messages: AiTurn[];
    maxTokens: number;
    temperature: number;
    timeoutMs: number;
    stream: boolean;
  }): Promise<Response> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const started = Date.now();
      try {
        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          signal: AbortSignal.timeout(input.timeoutMs),
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: input.temperature,
            max_tokens: input.maxTokens,
            stream: input.stream,
            messages: input.messages,
          }),
        });
        if (!res.ok) {
          logProvider(attempt === 0 && RETRY_STATUSES.has(res.status) ? 'ai.provider.retry' : 'ai.provider.error', {
            status: res.status,
            model,
            durationMs: Date.now() - started,
          });
          if (RETRY_STATUSES.has(res.status) && attempt === 0) continue;
          throw new Error(`Provider answered ${res.status}`);
        }
        return res;
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Provider answered')) throw error;
        lastError = error instanceof Error ? error : new Error('Provider request failed');
        logProvider('ai.provider.error', {
          status: isAbort(error) ? 'timeout' : 'network',
          model,
          durationMs: Date.now() - started,
        });
        if (isAbort(error) || attempt === 1) throw lastError;
      }
    }
    throw lastError ?? new Error('Provider request failed');
  }

  return {
    name: model,
    async complete({ messages, maxTokens, temperature = 0.3, timeoutMs }) {
      const res = await call({
        messages,
        maxTokens,
        temperature,
        timeoutMs: timeoutMs ?? narrationTimeoutMs(),
        stream: false,
      });
      const body = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { total_tokens?: number };
      };
      if (typeof body.usage?.total_tokens === 'number') {
        logProvider('ai.provider.usage', { model, tokens: body.usage.total_tokens });
      }
      const text = body.choices?.[0]?.message?.content?.trim();
      if (!text) throw new Error('Provider answered without text');
      return text;
    },
    async *stream({ messages, maxTokens, temperature = 0.2, timeoutMs }) {
      const res = await call({
        messages,
        maxTokens,
        temperature,
        timeoutMs: timeoutMs ?? chatTimeoutMs(),
        stream: true,
      });
      if (!res.body) throw new Error('Provider answered without text');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let produced = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const piece = deltaFromSseLine(line);
            if (piece) {
              produced = true;
              yield piece;
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (!produced) throw new Error('Provider answered without text');
    },
  };
}

function deltaFromSseLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return '';
  const data = trimmed.slice(5).trim();
  if (!data || data === '[DONE]') return '';
  try {
    const json = JSON.parse(data) as {
      choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
    };
    return json.choices?.[0]?.delta?.content || json.choices?.[0]?.message?.content || '';
  } catch {
    return '';
  }
}
