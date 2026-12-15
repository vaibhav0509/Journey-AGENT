// `npm run voice:check`: manual check of the speech models in .env. Speaks one sentence, saves the audio so you can
// listen to it, then sends that audio back to speech-to-text and prints what it heard. Free models cost nothing, paid ones do.
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audioFormat, loadLlmConfig, speak, transcribe, voiceEnabled } from './index.ts';

const SENTENCE = 'Hello! I can show you how to import your contacts. Shall we start?';

try {
  const config = loadLlmConfig();
  if (!voiceEnabled(config)) throw new Error('Voice is off: set VOICE_STT_MODEL and VOICE_TTS_MODEL in .env (see .env.example).');
  console.log(`Speech models: ${config.ttsModel}${config.ttsVoice ? ` (voice ${config.ttsVoice})` : ''}, ${config.sttModel}`);

  let started = Date.now();
  const { audio, contentType } = await speak(config, SENTENCE);
  const file = join(tmpdir(), 'journey-agent-voice-check.mp3');
  await writeFile(file, audio);
  console.log(`Spoke ${SENTENCE.length} characters in ${Date.now() - started} ms: ${audio.length} bytes of ${contentType}. Listen: ${file}`);

  started = Date.now();
  const text = await transcribe(config, audio, audioFormat(contentType) ?? 'mp3');
  console.log(`Heard it back in ${Date.now() - started} ms: "${text}"`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
