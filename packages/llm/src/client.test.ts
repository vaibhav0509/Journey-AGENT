import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { embed, loadLlmConfig, LlmConfigError, LlmError, streamChat, type ChatEvent, type LlmConfig } from './index.ts';

// Mock OpenAI-compatible server: each test sets `handler`; every request body is recorded.
let handler: (body: any, res: ServerResponse) => void;
const requests: { body: any; auth?: string }[] = [];
const server = createServer(async (req: IncomingMessage, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  requests.push({ body, auth: req.headers.authorization });
  handler(body, res);
});
let config: LlmConfig;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  config = { baseUrl: `http://localhost:${port}/v1`, apiKey: 'test-key', model: 'main', timeoutMs: 2000, maxOutputTokens: 100 };
});
after(() => server.close());

const sse = (res: ServerResponse, chunks: unknown[]) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end('data: [DONE]\n\n');
};
const delta = (d: unknown, finish: string | null = null) => ({ choices: [{ delta: d, finish_reason: finish }] });
const collect = async (cfg: LlmConfig, signal?: AbortSignal) => {
  const events: ChatEvent[] = [];
  for await (const e of streamChat(cfg, { messages: [{ role: 'user', content: 'hi' }] }, signal)) events.push(e);
  return events;
};

test('streams text, assembles a fragmented tool call, reports usage', async () => {
  requests.length = 0;
  handler = (_body, res) =>
    sse(res, [
      delta({ content: 'Hel' }),
      delta({ content: 'lo' }),
      delta({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'run_journey', arguments: '{"journey_' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: 'id":"import-contacts"}' } }] }, 'tool_calls'),
      { choices: [], usage: { prompt_tokens: 12, completion_tokens: 5 } },
    ]);
  const events = await collect(config);
  assert.deepEqual(events, [
    { type: 'text', text: 'Hel' },
    { type: 'text', text: 'lo' },
    { type: 'tool_call', id: 'call_1', name: 'run_journey', args: { journey_id: 'import-contacts' }, rawArgs: '{"journey_id":"import-contacts"}' },
    { type: 'done', model: 'main', finishReason: 'tool_calls', usage: { inputTokens: 12, outputTokens: 5 } },
  ]);
  assert.equal(requests[0].auth, 'Bearer test-key');
  assert.equal(requests[0].body.stream, true);
  assert.equal(requests[0].body.max_tokens, 100);
});

test('invalid tool-call JSON gives args null instead of throwing', async () => {
  handler = (_b, res) => sse(res, [delta({ tool_calls: [{ index: 0, id: 'c', function: { name: 'x', arguments: '{oops' } }] })]);
  const call = (await collect(config)).find((e) => e.type === 'tool_call');
  assert.equal(call?.type === 'tool_call' && call.args, null);
});

test('retries once on a 503, then succeeds', async () => {
  requests.length = 0;
  let calls = 0;
  handler = (_b, res) => (calls++ === 0 ? res.writeHead(503).end('busy') : sse(res, [delta({ content: 'ok' })]));
  const events = await collect(config);
  assert.equal(requests.length, 2);
  assert.deepEqual(events[0], { type: 'text', text: 'ok' });
});

test('does not retry a 400, and says why', async () => {
  requests.length = 0;
  handler = (_b, res) => res.writeHead(400).end('{"error":{"message":"bad model"}}');
  await assert.rejects(collect(config), (e: LlmError) => e.status === 400 && /bad model/.test(e.message));
  assert.equal(requests.length, 1);
});

test('uses the fallback model after the main model fails twice', async () => {
  requests.length = 0;
  handler = (body, res) => (body.model === 'main' ? res.writeHead(500).end() : sse(res, [delta({ content: 'from fallback' })]));
  const events = await collect({ ...config, fallbackModel: 'backup' });
  assert.deepEqual(requests.map((r) => r.body.model), ['main', 'main', 'backup']);
  assert.deepEqual(events.at(-1), { type: 'done', model: 'backup', finishReason: null, usage: null });
});

test('times out a stalled request', async () => {
  handler = () => {}; // never answers
  await assert.rejects(collect({ ...config, timeoutMs: 100 }), /timed out/);
});

test('a cancelled request is not retried', async () => {
  requests.length = 0;
  handler = () => {};
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(collect(config, controller.signal), /cancelled/);
  assert.equal(requests.length, 1);
});

test('config: placeholders are refused with the names to set', () => {
  assert.throws(
    () => loadLlmConfig({ LLM_BASE_URL: 'replace-me', LLM_API_KEY: 'replace-me', LLM_MODEL: 'replace-me' }),
    (e: LlmConfigError) => /LLM_BASE_URL, LLM_MODEL, LLM_API_KEY/.test(e.message),
  );
  assert.throws(() => loadLlmConfig({ LLM_BASE_URL: 'ftp://x', LLM_MODEL: 'm' }), /http/);
  assert.throws(() => loadLlmConfig({ LLM_BASE_URL: 'http://x', LLM_MODEL: 'm', LLM_TIMEOUT_MS: '-5' }), /LLM_TIMEOUT_MS/);
});

test('config: valid values, empty key allowed for local models, defaults applied', () => {
  assert.deepEqual(loadLlmConfig({ LLM_BASE_URL: 'http://localhost:11434/v1/', LLM_API_KEY: '', LLM_MODEL: 'local' }), {
    baseUrl: 'http://localhost:11434/v1', apiKey: '', model: 'local', fallbackModel: undefined, timeoutMs: 60000, maxOutputTokens: 1024, embeddingModel: undefined, sttModel: undefined, ttsModel: undefined, ttsVoice: undefined,
  });
});

test('embed: batches of 64 in input order, tokens summed; no model or a failure throws', async () => {
  const texts = Array.from({ length: 70 }, (_, i) => `text ${i}`);
  requests.length = 0;
  handler = (body, res) => {
    // Out of order on purpose: results are matched by index.
    const data = body.input.map((t: string, index: number) => ({ index, embedding: [Number(t.split(' ')[1])] })).reverse();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data, usage: { prompt_tokens: body.input.length } }));
  };
  const result = await embed({ ...config, embeddingModel: 'emb' }, texts);
  assert.deepEqual(result.vectors.map((v) => v[0]), texts.map((_, i) => i));
  assert.equal(result.tokens, 70);
  assert.deepEqual(requests.map((r) => [r.body.model, r.body.input.length, r.auth]), [['emb', 64, 'Bearer test-key'], ['emb', 6, 'Bearer test-key']]);

  await assert.rejects(embed(config, ['x']), /EMBEDDING_MODEL/);
  handler = (_b, res) => res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'bad model' } }));
  await assert.rejects(embed({ ...config, embeddingModel: 'emb' }, ['x']), (e: LlmError) => /bad model/.test(e.message) && !e.transient);
});

// Speech (voice helper): the request shapes the provider documents, and every failure as an LlmError.
test('speech: voice is on only when both models are set; audio formats are matched by MIME type', async () => {
  const { voiceEnabled, audioFormat } = await import('./index.ts');
  assert.equal(voiceEnabled(config), false);
  assert.equal(voiceEnabled({ ...config, sttModel: 'stt' }), false);
  assert.equal(voiceEnabled({ ...config, sttModel: 'stt', ttsModel: 'tts' }), true);
  assert.equal(audioFormat('audio/webm;codecs=opus'), 'webm');
  assert.equal(audioFormat('Audio/MP4'), 'm4a');
  assert.equal(audioFormat('text/html'), null);
  assert.equal(audioFormat(undefined), null);
  const loaded = loadLlmConfig({ LLM_BASE_URL: 'http://x/v1', LLM_MODEL: 'm', VOICE_STT_MODEL: 'a', VOICE_TTS_MODEL: 'b', VOICE_TTS_VOICE: 'nadine' });
  assert.deepEqual([loaded.sttModel, loaded.ttsModel, loaded.ttsVoice], ['a', 'b', 'nadine']);
});

test('transcribe: sends base64 audio with its format and returns the trimmed text', async () => {
  const { transcribe } = await import('./index.ts');
  requests.length = 0;
  handler = (_b, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: ' how do I import contacts \n', usage: {} }));
  const text = await transcribe({ ...config, sttModel: 'stt-model' }, new Uint8Array([1, 2, 3]), 'webm');
  assert.equal(text, 'how do I import contacts');
  assert.deepEqual(requests[0].body, { model: 'stt-model', input_audio: { data: 'AQID', format: 'webm' } });
  assert.equal(requests[0].auth, 'Bearer test-key');
});

test('transcribe: provider errors and a missing model are LlmErrors; 429 is worth retrying', async () => {
  const { transcribe } = await import('./index.ts');
  await assert.rejects(transcribe(config, new Uint8Array([1]), 'webm'), /VOICE_STT_MODEL/);
  handler = (_b, res) => res.writeHead(429, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'slow down' } }));
  await assert.rejects(transcribe({ ...config, sttModel: 's' }, new Uint8Array([1]), 'webm'), (e: LlmError) => e instanceof LlmError && e.status === 429 && e.transient);
  handler = (_b, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"no":"text"}');
  await assert.rejects(transcribe({ ...config, sttModel: 's' }, new Uint8Array([1]), 'webm'), /no text/);
});

test('speak: asks for mp3 with the configured voice and returns the audio bytes', async () => {
  const { speak } = await import('./index.ts');
  requests.length = 0;
  handler = (_b, res) => res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(Buffer.from([9, 8, 7]));
  const out = await speak({ ...config, ttsModel: 'tts-model', ttsVoice: 'nadine' }, 'Hello there');
  assert.deepEqual([...out.audio], [9, 8, 7]);
  assert.equal(out.contentType, 'audio/mpeg');
  assert.deepEqual(requests[0].body, { model: 'tts-model', input: 'Hello there', response_format: 'mp3', voice: 'nadine' });
  await speak({ ...config, ttsModel: 'tts-model' }, 'No voice set');
  assert.equal('voice' in requests[1].body, false);
});

test('speak: a reply that is not audio, an empty one, an error and a missing model all fail', async () => {
  const { speak } = await import('./index.ts');
  await assert.rejects(speak(config, 'hi'), /VOICE_TTS_MODEL/);
  handler = (_b, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  await assert.rejects(speak({ ...config, ttsModel: 't' }, 'hi'), /no audio/);
  handler = (_b, res) => res.writeHead(200, { 'content-type': 'audio/mpeg' }).end();
  await assert.rejects(speak({ ...config, ttsModel: 't' }, 'hi'), /no audio/);
  handler = (_b, res) => res.writeHead(500).end('{"error":"boom"}');
  await assert.rejects(speak({ ...config, ttsModel: 't' }, 'hi'), (e: LlmError) => e.status === 500 && e.transient);
});
