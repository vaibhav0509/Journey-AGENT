// LLM settings come from the environment only: keys stay on the backend, never in the browser (plan 5.2, 5.5).

export interface LlmConfig {
  /** OpenAI-compatible base URL, e.g. https://api.openai.com/v1 or http://localhost:11434/v1 (Ollama). */
  baseUrl: string;
  /** Empty when the provider needs none (local Ollama). */
  apiKey: string;
  model: string;
  /** Tried once when the main model keeps failing (plan 5.5 Reliability). */
  fallbackModel?: string;
  timeoutMs: number;
  maxOutputTokens: number;
  /** Same provider's /embeddings model for the knowledge base, e.g. openai/text-embedding-3-small; knowledge is off without it. */
  embeddingModel?: string;
  /** Speech for the voice helper at the same provider: /audio/transcriptions and /audio/speech. Voice is off unless both models are set. */
  sttModel?: string;
  ttsModel?: string;
  /** The text-to-speech voice, when the model needs one (HeyGen: nadine, bram, ...). */
  ttsVoice?: string;
}

export class LlmConfigError extends Error {}

const PLACEHOLDER = 'replace-me';

export function loadLlmConfig(env: Record<string, string | undefined> = process.env): LlmConfig {
  const value = (name: string) => env[name]?.trim() ?? '';
  const unset = ['LLM_BASE_URL', 'LLM_MODEL'].filter((name) => !value(name) || value(name).includes(PLACEHOLDER));
  if (value('LLM_API_KEY').includes(PLACEHOLDER)) unset.push('LLM_API_KEY');
  if (unset.length) {
    throw new LlmConfigError(`LLM is not configured: set ${unset.join(', ')} in .env (see .env.example).`);
  }
  const baseUrl = value('LLM_BASE_URL').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) throw new LlmConfigError('LLM_BASE_URL must start with http:// or https://');
  return {
    baseUrl,
    apiKey: value('LLM_API_KEY'),
    model: value('LLM_MODEL'),
    fallbackModel: value('LLM_FALLBACK_MODEL') || undefined,
    timeoutMs: positiveInt(value('LLM_TIMEOUT_MS'), 'LLM_TIMEOUT_MS', 60_000),
    maxOutputTokens: positiveInt(value('LLM_MAX_OUTPUT_TOKENS'), 'LLM_MAX_OUTPUT_TOKENS', 1024),
    embeddingModel: value('EMBEDDING_MODEL') || undefined,
    sttModel: value('VOICE_STT_MODEL') || undefined,
    ttsModel: value('VOICE_TTS_MODEL') || undefined,
    ttsVoice: value('VOICE_TTS_VOICE') || undefined,
  };
}

function positiveInt(raw: string, name: string, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new LlmConfigError(`${name} must be a positive whole number`);
  return n;
}
