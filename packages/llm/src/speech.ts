// Speech for the voice helper: speech-to-text and text-to-speech at the same provider and key as chat (OpenRouter's
// /audio/transcriptions and /audio/speech). Server-only, like the rest of this package (AGENTS.md, LLM).
import { LlmError } from './client.ts';
import type { LlmConfig } from './config.ts';

const SPEECH_TIMEOUT_MS = 20_000; // a voice reply that takes longer is no use to a visitor who is waiting for it

/** Speech is on only when both models are set (VOICE_STT_MODEL and VOICE_TTS_MODEL). */
export const voiceEnabled = (config: LlmConfig) => !!(config.sttModel && config.ttsModel);

// What the widget's recorder can produce (MediaRecorder: webm or ogg in Chrome and Firefox, mp4 in Safari), by MIME type.
const FORMATS: Record<string, string> = {
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
};

/** The provider's name for a Content-Type such as `audio/webm;codecs=opus`, or null when it isn't audio we accept. */
export function audioFormat(contentType: string | undefined): string | null {
  return FORMATS[(contentType ?? '').split(';')[0].trim().toLowerCase()] ?? null;
}

async function call(config: LlmConfig, path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(Math.min(config.timeoutMs, SPEECH_TIMEOUT_MS));
  try {
    return await fetch(`${config.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    throw new LlmError(timeout.aborted ? 'Speech request timed out' : `Speech request failed: ${(error as Error).message}`, undefined, true);
  }
}

async function failed(res: Response, what: string): Promise<LlmError> {
  const detail = await res.json().then((b) => JSON.stringify(b?.error ?? '').slice(0, 300), () => '');
  return new LlmError(`${what} failed: HTTP ${res.status} ${detail}`, res.status, res.status === 429 || res.status >= 500);
}

/** What the visitor said. `format` comes from audioFormat(). Throws LlmError when the provider fails or no model is set. */
export async function transcribe(config: LlmConfig, audio: Uint8Array, format: string, signal?: AbortSignal): Promise<string> {
  if (!config.sttModel) throw new LlmError('No speech-to-text model: set VOICE_STT_MODEL');
  const res = await call(config, '/audio/transcriptions', { model: config.sttModel, input_audio: { data: Buffer.from(audio).toString('base64'), format } }, signal);
  if (!res.ok) throw await failed(res, 'Transcription');
  const body = await res.json().catch(() => null);
  if (typeof body?.text !== 'string') throw new LlmError('Transcription failed: the provider sent no text');
  return body.text.trim();
}

/** The text as spoken audio (mp3). Throws LlmError when the provider fails or no model is set. */
export async function speak(config: LlmConfig, text: string, signal?: AbortSignal): Promise<{ audio: Uint8Array; contentType: string }> {
  if (!config.ttsModel) throw new LlmError('No text-to-speech model: set VOICE_TTS_MODEL');
  const res = await call(config, '/audio/speech', { model: config.ttsModel, input: text, response_format: 'mp3', ...(config.ttsVoice ? { voice: config.ttsVoice } : {}) }, signal);
  if (!res.ok) throw await failed(res, 'Speech');
  const audio = new Uint8Array(await res.arrayBuffer());
  const contentType = res.headers.get('content-type') ?? '';
  if (!audio.length || !contentType.startsWith('audio/')) throw new LlmError('Speech failed: the provider sent no audio');
  return { audio, contentType };
}
