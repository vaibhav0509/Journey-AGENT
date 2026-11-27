// One interface for every model: messages + tools in, streamed text or tool calls out (plan 5.5).
// Speaks the OpenAI-compatible chat completions API, so cloud providers and Ollama share one code path (plan section 8, #6).
import type { LlmConfig } from './config.ts';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export type ChatEvent =
  | { type: 'text'; text: string }
  /** `args` is null when the model sent invalid JSON; the caller validates it either way (plan 5.5 Tool-call validation). */
  | { type: 'tool_call'; id: string; name: string; args: unknown; rawArgs: string }
  | { type: 'done'; model: string; finishReason: string | null; usage: Usage | null };

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolDefinition[];
}

export class LlmError extends Error {
  readonly status?: number;
  /** Worth retrying: network failure, timeout, 408, 429 or 5xx. */
  readonly transient: boolean;

  constructor(message: string, status?: number, transient = false) {
    super(message);
    this.status = status;
    this.transient = transient;
  }
}

/**
 * Streams one reply. Before any output arrives, a transient failure (network, timeout, 408, 429, 5xx)
 * is retried once, then the fallback model is tried once. After output has started, errors are thrown.
 */
export async function* streamChat(config: LlmConfig, request: ChatRequest, signal?: AbortSignal): AsyncGenerator<ChatEvent> {
  const attempts = [config.model, config.model, ...(config.fallbackModel ? [config.fallbackModel] : [])];
  for (let i = 0; ; i++) {
    let started = false;
    try {
      for await (const event of streamOnce(config, attempts[i], request, signal)) {
        started = true;
        yield event;
      }
      return;
    } catch (error) {
      const retryable = error instanceof LlmError && error.transient && !signal?.aborted;
      if (started || !retryable || i === attempts.length - 1) throw error;
    }
  }
}

async function* streamOnce(config: LlmConfig, model: string, request: ChatRequest, signal?: AbortSignal): AsyncGenerator<ChatEvent> {
  const timeout = AbortSignal.timeout(config.timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: request.messages,
        ...(request.tools?.length ? { tools: request.tools } : {}),
        stream: true,
        stream_options: { include_usage: true },
        // shortcut: max_tokens is the widest-supported name; switch to max_completion_tokens if the chosen provider rejects it
        max_tokens: config.maxOutputTokens,
      }),
      signal: combined,
    });
  } catch (error) {
    throw toLlmError(error, timeout);
  }
  if (!res.ok || !res.body) {
    const body = (await res.text().catch(() => '')).slice(0, 300);
    throw new LlmError(`LLM request failed: HTTP ${res.status} ${body}`.trim(), res.status, [408, 429].includes(res.status) || res.status >= 500);
  }

  const calls = new Map<number, { id: string; name: string; args: string }>();
  let finishReason: string | null = null;
  let usage: Usage | null = null;
  try {
    for await (const data of sseData(res.body)) {
      if (data === '[DONE]') break;
      const chunk = JSON.parse(data);
      if (chunk.error) throw new LlmError(`LLM stream error: ${chunk.error.message ?? JSON.stringify(chunk.error)}`);
      if (chunk.usage) usage = { inputTokens: chunk.usage.prompt_tokens ?? 0, outputTokens: chunk.usage.completion_tokens ?? 0 };
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      if (choice.delta?.content) yield { type: 'text', text: choice.delta.content };
      // Tool calls arrive in fragments keyed by index; assemble them and emit when the stream ends.
      for (const part of choice.delta?.tool_calls ?? []) {
        const call = calls.get(part.index) ?? { id: '', name: '', args: '' };
        call.id ||= part.id ?? '';
        call.name += part.function?.name ?? '';
        call.args += part.function?.arguments ?? '';
        calls.set(part.index, call);
      }
    }
  } catch (error) {
    throw error instanceof LlmError ? error : toLlmError(error, timeout);
  }
  for (const call of calls.values()) {
    yield { type: 'tool_call', id: call.id, name: call.name, args: parseJson(call.args), rawArgs: call.args };
  }
  yield { type: 'done', model, finishReason, usage };
}

/** Yields the `data:` payloads of a server-sent-events stream. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) if (line.startsWith('data:')) yield line.slice(5).trim();
  }
  if (buffer.startsWith('data:')) yield buffer.slice(5).trim();
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return null;
  }
}

function toLlmError(error: unknown, timeout: AbortSignal): LlmError {
  if (timeout.aborted) return new LlmError('LLM request timed out', undefined, true);
  if (error instanceof Error && error.name === 'AbortError') return new LlmError('LLM request cancelled');
  return new LlmError(`LLM request failed: ${error instanceof Error ? error.message : String(error)}`, undefined, true);
}
