// Embeddings for the knowledge base (plan 5.6): the same OpenAI-compatible provider and key as chat, its /embeddings endpoint.
import { LlmError } from './client.ts';
import type { LlmConfig } from './config.ts';

export interface Embeddings {
  vectors: number[][];
  tokens: number;
}

const BATCH = 64; // inputs per request; providers cap it (OpenAI: 2048), small batches keep each request short

/** One vector per text, in order. Throws LlmError when the provider fails or no embedding model is set. */
export async function embed(config: LlmConfig, texts: string[], signal?: AbortSignal): Promise<Embeddings> {
  if (!config.embeddingModel) throw new LlmError('No embedding model: set EMBEDDING_MODEL');
  const out: Embeddings = { vectors: [], tokens: 0 };
  for (let i = 0; i < texts.length; i += BATCH) {
    const timeout = AbortSignal.timeout(config.timeoutMs);
    let res: Response;
    try {
      res = await fetch(`${config.baseUrl}/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
        body: JSON.stringify({ model: config.embeddingModel, input: texts.slice(i, i + BATCH) }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      throw new LlmError(timeout.aborted ? 'Embedding request timed out' : `Embedding request failed: ${(error as Error).message}`, undefined, true);
    }
    const body = await res.json().catch(() => null);
    const data: { index: number; embedding: number[] }[] | undefined = body?.data;
    if (!res.ok || !Array.isArray(data) || data.length !== Math.min(BATCH, texts.length - i)) {
      throw new LlmError(`Embedding request failed: HTTP ${res.status} ${JSON.stringify(body?.error ?? '').slice(0, 300)}`, res.status, res.status === 429 || res.status >= 500);
    }
    for (const d of [...data].sort((a, b) => a.index - b.index)) out.vectors.push(d.embedding);
    out.tokens += body.usage?.prompt_tokens ?? 0;
  }
  return out;
}
